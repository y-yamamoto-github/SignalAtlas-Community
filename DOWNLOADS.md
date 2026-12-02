# Downloads

Signal Atlas is available here as source code. It maps on-site Wi-Fi measurements on floor plans for macOS and Windows. Build instructions are in the [README](README.md). This public repository has no downloadable application release or Foundation-signed executable at this time. See the [Code signing policy](CODE_SIGNING.md).

## Removing a local build

On Windows, quit Signal Atlas and delete the executable. On macOS, quit the app and move Signal Atlas from Applications to the Trash. Use the survey list to delete saved surveys before removing the application if desired. On Windows the local WebView2 profile is stored in `%LOCALAPPDATA%\SignalAtlas\WebView2`. Exported files remain in the folders where they were saved.
