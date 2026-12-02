# Third-party notices

This file covers components used when building Signal Atlas. Each component retains its own terms.

- The Windows desktop project references [Microsoft.Web.WebView2 1.0.4370.26](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4370.26). Its SDK package contains both `LICENSE.txt` and `NOTICE.txt`. The separately installed [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) has its own terms.
- The Windows executable includes the .NET runtime, Windows Desktop runtime and app host. The build collects the license and notice files of the resolved runtime packs and WebView2 package into `dist/SignalAtlas-Windows-THIRD-PARTY-NOTICES.txt`. Include this file with any distribution of the executable. Microsoft documents additional terms for Windows binaries, including single-file runtimes. See its [.NET license information for Windows](https://github.com/dotnet/core/blob/main/license-information-windows.md).
- The macOS build downloads the pinned [ESnet iPerf3 3.22.1](https://github.com/esnet/iperf/tree/3.22.1) source archive and checks its SHA-256. The build includes the upstream `LICENSE` file in `Signal Atlas.app/Contents/Resources/Licenses/iperf3.txt`.
