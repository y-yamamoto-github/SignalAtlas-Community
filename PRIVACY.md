# Privacy policy

Signal Atlas stores surveys on the device. A survey may contain a floor plan, manually placed measurement points, access point names and identifiers (SSIDs and BSSIDs), signal measurements and timestamps. Desktop editions use a local web-view profile. The browser edition uses the browser's local storage for the application origin. The project does not operate an analytics service or a server that receives survey records.

The operating system controls Wi-Fi scan permissions, including location permission where needed to return network names and identifiers. When the operator starts an HTTP or iPerf performance measurement on macOS, the app sends test traffic to the server the operator chose. That server can observe the device's connection and IP address. Exporting a survey or report writes to a file selected by the operator. Exported files can contain network identifiers and floor plans.

On Kali Linux, the application uses GTK and WebKitGTK with its own local profile and an authenticated loopback server. Wireless measurements use the local Linux Wi-Fi interface and NetworkManager.

On Windows, the desktop application uses Microsoft Edge WebView2. Microsoft describes required and optional runtime diagnostics, Windows diagnostic settings and SmartScreen in its [WebView2 privacy documentation](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy) and [privacy statement](https://privacy.microsoft.com/privacystatement). On macOS, the application uses Apple's WebKit and operating-system Wi-Fi services. [Apple privacy policy](https://www.apple.com/legal/privacy/)

To delete a survey, open the survey list, select the survey and choose the delete action. Previously exported files can be removed separately from the location where they were saved.
