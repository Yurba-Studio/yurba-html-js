# tools/v8/trim.sh (Git Bash), run by sync.cmd after every sync, so the checkout stays small without anyone
# remembering it. Safe to run again at any time; it never touches working trees, our patched files or out\.
# - git: every repository in the checkout (V8 and its dependencies) is cut to its checked-out commit: refs
#   dropped, history cut, gc. A sync takes it from about 5.5 GB of git data to under 0.4 GB.
# - Rust toolchain (needed for Temporal): the compiler's and std's debug symbols (*.pdb, ~1.3 GB), the downloaded
#   archive (~0.4 GB) and the IDE/lint tools (rust-analyzer, clippy) go; rustc and the std libraries stay.
# - the CIPD download cache.
work="${YURBA_V8BUILD:-$(cd "$(dirname "$0")/../../../v8build" && pwd)}"
cd "$work/v8" || exit 1
find . -mindepth 1 -maxdepth 4 -name .git -type d -not -path "./out/*" | while read g; do
  r=$(dirname "$g")
  before=$(du -sm "$g" 2>/dev/null | cut -f1)
  [ "${before:-0}" -lt 30 ] && continue
  (
    cd "$r" || exit
    head=$(git rev-parse HEAD) || exit
    git symbolic-ref -d refs/remotes/origin/HEAD 2>/dev/null
    git for-each-ref --format='delete %(refname)' refs/remotes refs/heads refs/tags | git update-ref --stdin
    echo "$head" > .git/shallow
    git reflog expire --expire=now --all
    git -c gc.auto=0 gc --prune=now -q
    [ "$(git rev-parse HEAD)" = "$head" ] || echo "HEAD CHANGED in $r"
  )
  after=$(du -sm "$g" 2>/dev/null | cut -f1)
  echo "git $r: ${before} MB -> ${after} MB"
done
rust=third_party/rust-toolchain
if [ -d "$rust/bin" ]; then
  find "$rust" -name "*.pdb" -delete
  rm -f "$rust"/.Win_rust-toolchain-*.tar.xz "$rust"/bin/rust-analyzer.exe "$rust"/bin/clippy-driver.exe "$rust"/bin/cargo-clippy.exe
  echo "rust toolchain trimmed"
fi
rm -rf "$work/cipd-cache"
echo TRIM_DONE
