#include <yurba/html/js/engine.h>
#include <string_view>
#include <windows.h>
#include <shellapi.h>

#pragma comment(lib, "shell32.lib")

namespace yurba::html::js
{
	void answer_snapshot_switch()
	{
		const std::wstring_view name = L"--write-snapshot=";

		int count = 0;
		wchar_t** args = CommandLineToArgvW(GetCommandLineW(), &count);
		if(!args) return;

		if(count == 2 && std::wstring_view(args[1]).starts_with(name))
		{
			const bool ok = write_snapshot(args[1] + name.size());

			// no static destructors: V8's threads still run
			TerminateProcess(GetCurrentProcess(), ok ? 0 : 1);
		}

		LocalFree(args);
	}
} // namespace yurba::html::js
