// yurba-snapshot <dll> <file>: has a DLL with the engine write its snapshot (yurba_add_snapshot)
#include <windows.h>
#include <cstdio>

int wmain(int argc, wchar_t** argv)
{
	if(argc != 3)
	{
		fprintf(stderr, "yurba-snapshot <dll> <file>\n");
		return 2;
	}

	HMODULE dll = LoadLibraryExW(argv[1], nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
	if(!dll)
	{
		fprintf(stderr, "yurba-snapshot: %ls does not load (error %lu)\n", argv[1], GetLastError());
		return 1;
	}

	using write_fn = int (*)(const wchar_t* file);
	auto write = reinterpret_cast<write_fn>(GetProcAddress(dll, "yurba_write_snapshot"));
	if(!write)
	{
		fprintf(stderr, "yurba-snapshot: %ls has no yurba_write_snapshot\n", argv[1]);
		return 1;
	}

	const int ok = write(argv[2]);

	// no DLL detach: V8's threads still run
	TerminateProcess(GetCurrentProcess(), ok ? 0 : 1);
}
