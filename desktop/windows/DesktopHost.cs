using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SignalAtlas
{
    internal sealed class DesktopHost
    {
        internal const string Origin = "https://signalatlas.local";
        private const string Product = "Signal Atlas";
        private const int MaxExportBase64 = 96 * 1024 * 1024;
        private static readonly Dictionary<string, string> GraphTitles = new Dictionary<string, string>
        {
            { "signal", "SSID別の電波強度" }, { "channel", "チャンネルの重なり" },
            { "survey", "測定地点の電波強度" }, { "link", "接続中Wi-Fiの電波強度" }
        };
        private static readonly Dictionary<string, string> Mime = new Dictionary<string, string>
        {
            { ".html", "text/html; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
            { ".js", "text/javascript; charset=utf-8" }, { ".png", "image/png" }
        };
        private readonly Dictionary<string, AppWindow> graphs = new Dictionary<string, AppWindow>();
        private readonly bool smokeTest;
        private readonly string profile;
        private string SmokeBackupPath => Path.Combine(profile, "smoke-backup.json");
        private readonly AppWindow main;
        private CoreWebView2Environment environment;
        private bool closing;
        private bool scanning;
        private bool exporting;
        private int exitCode;
        private string smokeStage = "starting WinForms";

        private sealed class AppWindow : Form
        {
            internal readonly WebView2 View;
            internal readonly string Kind;

            internal AppWindow(string kind)
            {
                Kind = kind;
                Text = kind == null ? Product : GraphTitles[kind] + " — " + Product;
                AutoScaleMode = AutoScaleMode.Dpi;
                StartPosition = FormStartPosition.CenterScreen;
                ClientSize = kind == null ? new Size(1200, 790) : new Size(940, 650);
                MinimumSize = kind == null ? new Size(460, 400) : new Size(430, 380);
                BackColor = Color.FromArgb(10, 23, 40);
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                View = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor };
                Controls.Add(View);
            }
        }

        private DesktopHost(bool smokeTest)
        {
            this.smokeTest = smokeTest;
            profile = smokeTest ? Path.Combine(Path.GetTempPath(), "SignalAtlas-smoke-" + Guid.NewGuid().ToString("N"))
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SignalAtlas", "WebView2");
            main = new AppWindow(null);
        }

        public static int Run(bool smokeTest = false)
        {
            var host = new DesktopHost(smokeTest);
            using (host.main)
            using (var timeout = new System.Windows.Forms.Timer { Interval = 60000 })
            {
                if (smokeTest)
                {
                    // Only the explicit smoke success message changes this to zero.
                    host.exitCode = 1;
                    timeout.Tick += (s, e) => host.Fail("パッケージの動作確認がタイムアウトしました。");
                    timeout.Start();
                }
                host.main.Shown += async (s, e) => await host.StartAsync();
                host.main.FormClosing += (s, e) => {
                    host.closing = true;
                    foreach (var child in new List<AppWindow>(host.graphs.Values)) child.Close();
                };
                Application.Run(host.main);
            }
            if (smokeTest)
            {
                // The runtime can briefly retain profile files after all WebViews close.
                for (int i = 0; i < 15 && Directory.Exists(host.profile); i++)
                {
                    try { Directory.Delete(host.profile, true); }
                    catch (IOException) { System.Threading.Thread.Sleep(100); }
                    catch (UnauthorizedAccessException) { break; }
                }
            }
            return host.exitCode;
        }

        private async Task StartAsync()
        {
            try
            {
                RecordStage("creating WebView2 environment");
                environment = await CoreWebView2Environment.CreateAsync(null, profile);
                if (closing) return;
                RecordStage("initializing main window, WebView2 " + environment.BrowserVersionString);
                await PrepareAsync(main);
                if (closing) return;
                ConnectPage(main);
                main.View.CoreWebView2.Navigate(Origin + "/index.html");
            }
            catch (WebView2RuntimeNotFoundException) { Fail("Microsoft Edge WebView2 Runtime が見つかりません。Evergreen Runtime をインストールして再起動してください。"); }
            catch (Exception ex) { Fail("専用ウィンドウを開けませんでした。\n" + ex.Message); }
        }

        private void Fail(string message)
        {
            if (closing || main.IsDisposed) return;
            exitCode = 1;
            // WebView2 callbacks must unwind before running a modal dialog.
            main.BeginInvoke((Action)(() => {
                if (closing) return;
                if (smokeTest) Console.Error.WriteLine("Signal Atlas smoke failed (" + smokeStage + "): " + message);
                else MessageBox.Show(main, message, Product, MessageBoxButtons.OK, MessageBoxIcon.Error);
                main.Close();
            }));
        }

        private void RecordStage(string stage)
        {
            if (!smokeTest) return;
            smokeStage = stage;
            Console.Error.WriteLine("Signal Atlas smoke: " + stage);
        }

        private static bool LocalUri(string value, out Uri uri)
        {
            return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.Scheme == Uri.UriSchemeHttps &&
                uri.Host == "signalatlas.local" && uri.IsDefaultPort && uri.UserInfo.Length == 0;
        }

        private static bool AllowedPage(string value, AppWindow window)
        {
            if (!LocalUri(value, out var uri)) return false;
            return window.Kind == null ? uri.AbsolutePath == "/" || uri.AbsolutePath == "/index.html"
                : uri.AbsolutePath == "/graph-window.html" && uri.Fragment == "#" + window.Kind;
        }

        private async Task PrepareAsync(AppWindow window)
        {
            await window.View.EnsureCoreWebView2Async(environment);
            if (closing || window.IsDisposed) return;
            var core = window.View.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = true;
        }

        private void ConnectPage(AppWindow window)
        {
            var core = window.View.CoreWebView2;
            core.NavigationStarting += (s, e) => e.Cancel = !AllowedPage(e.Uri, window);
            core.FrameNavigationStarting += (s, e) => e.Cancel = true;
            core.LaunchingExternalUriScheme += (s, e) => e.Cancel = true;
            core.DownloadStarting += (s, e) => e.Cancel = true; // Exports use the app's Save dialog.
            core.WindowCloseRequested += (s, e) => { if (!closing && !window.IsDisposed) window.BeginInvoke((Action)window.Close); };
            core.NewWindowRequested += (s, e) => OpenGraph(window, e);
            core.WebMessageReceived += (s, e) => Receive(window, e);
            // Serve embedded files and APIs on a single HTTPS origin; there is no listening socket.
            core.AddWebResourceRequestedFilter("https://*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            core.AddWebResourceRequestedFilter("http://*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (s, e) => Serve(window, e);
            if (smokeTest)
            {
                core.ProcessFailed += (s, e) => Fail("WebView2 process failed: " + e.ProcessFailedKind);
                core.NavigationCompleted += async (s, e) => {
                    if (closing) return;
                    if (!e.IsSuccess) { Fail("画面を読み込めませんでした。 " + e.WebErrorStatus); return; }
                    RecordStage((window.Kind ?? "main") + " loaded (" + e.HttpStatusCode + ")");
                    try { await core.ExecuteScriptAsync(window.Kind == null ? SmokeMain : SmokeGraph); }
                    catch (Exception ex) { Fail(ex.Message); }
                };
            }
        }

        private async void OpenGraph(AppWindow opener, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            if (closing || opener != main || !LocalUri(e.Uri, out var uri) ||
                uri.AbsolutePath != "/graph-window.html" || uri.Fragment.Length < 2) return;
            string kind = uri.Fragment.Substring(1);
            if (!GraphTitles.ContainsKey(kind)) return;
            if (graphs.TryGetValue(kind, out var existing))
            {
                BringForward(existing);
                return;
            }
            var deferred = e.GetDeferral();
            AppWindow graph = null;
            try
            {
                graph = new AppWindow(kind);
                RecordStage("opening native " + kind + " window");
                graphs.Add(kind, graph);
                graph.FormClosed += (s, args) => {
                    graphs.Remove(kind);
                    if (!closing && main.View.CoreWebView2 != null)
                        main.View.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "graphClosed", kind }));
                };
                graph.Show();
                await PrepareAsync(graph);
                if (!closing && !graph.IsDisposed)
                {
                    // Assign the new web contents before registering request filters. The
                    // deferral holds navigation until the graph can serve its embedded files.
                    e.NewWindow = graph.View.CoreWebView2;
                    ConnectPage(graph);
                    BringForward(graph);
                }
            }
            catch (Exception ex)
            {
                if (graph != null && !graph.IsDisposed) graph.Close();
                if (!closing)
                {
                    if (smokeTest) Fail(ex.Message);
                    else main.BeginInvoke((Action)(() => MessageBox.Show(main, ex.Message, "グラフを開けませんでした")));
                }
            }
            finally { Complete(deferred); }
        }

        private static void BringForward(AppWindow window)
        {
            if (window.IsDisposed) return;
            if (window.WindowState == FormWindowState.Minimized) window.WindowState = FormWindowState.Normal;
            window.Activate();
            window.View.Focus();
        }

        private static void Complete(CoreWebView2Deferral deferred)
        {
            try { deferred.Complete(); }
            catch (System.Runtime.InteropServices.COMException) { /* The requesting WebView may have closed. */ }
            catch (ObjectDisposedException) { }
        }

        private CoreWebView2WebResourceResponse Response(Stream body, int status, string reason, string mime)
        {
            const string policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
            return environment.CreateWebResourceResponse(body, status, reason,
                "Content-Type: " + mime + "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: " + policy);
        }

        private CoreWebView2WebResourceResponse Json(string json, int status = 200, string reason = "OK")
        {
            return Response(new MemoryStream(Encoding.UTF8.GetBytes(json), false), status, reason, "application/json; charset=utf-8");
        }

        private async void Serve(AppWindow window, CoreWebView2WebResourceRequestedEventArgs e)
        {
            if (!LocalUri(e.Request.Uri, out var uri) || e.Request.Method != "GET")
            {
                e.Response = Response(null, 403, "Forbidden", "text/plain");
                return;
            }
            string path = uri.AbsolutePath;
            if (smokeTest && window == main && path == "/smoke/backup" && File.Exists(SmokeBackupPath))
            {
                try { e.Response = Json(File.ReadAllText(SmokeBackupPath)); }
                catch (IOException ex) { Fail(ex.Message); e.Response = Response(null, 500, "Read Failed", "text/plain"); }
                return;
            }
            bool scan = path == "/api/scan";
            if (!scan && path != "/api/reading")
            {
                string file = path == "/" ? "index.html" : path.Substring(1);
                Stream body = null;
                string mime = "text/plain";
                if (file.Length > 0 && file.IndexOfAny(new[] { '/', '\\', '%' }) < 0 && Mime.TryGetValue(Path.GetExtension(file), out mime))
                    body = typeof(DesktopHost).Assembly.GetManifestResourceStream("SignalAtlas.UI." + file);
                e.Response = body == null ? Response(null, 404, "Not Found", "text/plain") : Response(body, 200, "OK", mime);
                return;
            }
            if (window != main || !AllowedPage(main.View.CoreWebView2.Source, main))
            {
                e.Response = Response(null, 403, "Forbidden", "text/plain");
                return;
            }
            if (scan && scanning)
            {
                e.Response = Json(JsonSerializer.Serialize(new { ok = false, error = "周辺Wi-Fiをスキャン中です。" }), 409, "Conflict");
                return;
            }
            var deferred = e.GetDeferral();
            if (scan) scanning = true;
            try
            {
                string data = await Task.Run(() => scan ? WindowsRadio.ScanJson() : WindowsRadio.ReadJson());
                if (!closing)
                {
                    using var payload = JsonDocument.Parse(data);
                    e.Response = payload.RootElement.GetProperty("ok").GetBoolean() ? Json(data)
                        : Json(data, 503, "Service Unavailable");
                }
            }
            catch (Exception ex)
            {
                if (!closing) e.Response = Json(JsonSerializer.Serialize(new { ok = false, error = ex.Message }), 503, "Service Unavailable");
            }
            finally
            {
                if (scan) scanning = false;
                Complete(deferred);
            }
        }

        private void Receive(AppWindow window, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (closing || !AllowedPage(e.Source, window)) return;
            try
            {
                using (var message = JsonDocument.Parse(e.WebMessageAsJson))
                {
                    var value = message.RootElement;
                    string type = value.GetProperty("type").GetString();
                    if (type == "focusMain" && window != main) BringForward(main);
                    if (type == "focusGraph" && window == main &&
                        graphs.TryGetValue(value.GetProperty("kind").GetString(), out var graph)) BringForward(graph);
                    if (type == "saveExport" && window == main)
                    {
                        string id = value.GetProperty("id").GetString();
                        string name = value.GetProperty("name").GetString();
                        string data = value.GetProperty("base64").GetString();
                        main.BeginInvoke((Action)(() => SaveExport(id, name, data)));
                    }
                    if (smokeTest && type == "smokeFail") Fail(value.GetProperty("error").GetString());
                    if (smokeTest && type == "smokeStage") RecordStage(value.GetProperty("stage").GetString());
                    if (smokeTest && type == "smokePassed" && window == main && graphs.ContainsKey("channel"))
                    {
                        exitCode = 0;
                        RecordStage("received graph action in main window");
                        main.BeginInvoke((Action)main.Close);
                    }
                }
            }
            catch (Exception ex) when (ex is JsonException || ex is KeyNotFoundException || ex is InvalidOperationException || ex is ArgumentException)
            {
                if (smokeTest) Fail(ex.Message);
            }
        }

        private void ExportResult(string id, string result, string error = null)
        {
            if (!closing && main.View.CoreWebView2 != null)
                main.View.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new { type = "exportResult", id, result, error }));
        }

        private async void SaveExport(string id, string name, string base64)
        {
            if (closing) return;
            if (exporting)
            {
                ExportResult(id, null, "保存先の選択が完了してから、もう一度お試しください。");
                return;
            }
            exporting = true;
            try
            {
                if (String.IsNullOrEmpty(name) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                    name.Length > 255 || base64 == null || base64.Length > MaxExportBase64)
                    throw new InvalidDataException("書き出すファイル名またはデータが正しくありません。");
                string ext = Path.GetExtension(name).ToLowerInvariant();
                string description;
                switch (ext)
                {
                    case ".json": description = "調査データ"; break;
                    case ".csv": description = "測定ログ"; break;
                    case ".png": description = "PNG画像"; break;
                    default: throw new InvalidDataException("対応していない書き出し形式です。");
                }
                string destination = SelectExportDestination(name, ext, description);
                if (destination == null) { ExportResult(id, "cancelled"); return; }
                await Task.Run(() => WriteExport(destination, base64));
                ExportResult(id, "saved");
            }
            catch (Exception ex) { ExportResult(id, null, "ファイルを保存できませんでした。 " + ex.Message); }
            finally { exporting = false; }
        }

        private string SelectExportDestination(string name, string ext, string description)
        {
            if (smokeTest) return SmokeBackupPath;
            using var save = new SaveFileDialog {
                Title = "調査の書き出し", FileName = name, DefaultExt = ext.Substring(1),
                Filter = description + " (*" + ext + ")|*" + ext, RestoreDirectory = true,
                AddExtension = true, OverwritePrompt = true
            };
            return save.ShowDialog(main) == DialogResult.OK ? save.FileName : null;
        }

        private static void WriteExport(string destination, string base64)
        {
            string temporary = Path.Combine(Path.GetDirectoryName(destination), ".signalatlas-" + Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                File.WriteAllBytes(temporary, Convert.FromBase64String(base64));
                File.Move(temporary, destination, true);
            }
            finally { File.Delete(temporary); }
        }

        // CI runs the shipped EXE with an isolated, disposable profile. Exercise actual
        // IndexedDB, the radio endpoints, a backup round trip, and native graph IPC.
        private const string SmokeMain = @"void (async () => {
            if (!window.AtlasGraphHost || !window.AtlasStore || !document.querySelector('#tab-radio')) throw Error('Main UI missing');
            for (const api of ['reading','scan']) {
                const response = await fetch('/api/' + api);
                const data = await response.json();
                if (typeof data.ok !== 'boolean' || response.status !== (data.ok ? 200 : 503)) throw Error('Radio API: ' + api + ' ' + response.status);
                chrome.webview.postMessage({type:'smokeStage', stage:api + ' JSON received'});
            }
            const project = {id:'desktop-test', name:'テスト調査', demo:false, plan:null, points:[], radioScans:[]};
            await AtlasStore.saveProject(project);
            if (!(await AtlasStore.listProjects()).some(p => p.id === project.id)) throw Error('Storage unavailable');
            if (await AtlasExports.downloadBackup(project) !== 'saved') throw Error('Native export did not complete');
            const imported = await AtlasStore.parseBackup(await (await fetch('/smoke/backup')).text());
            if (imported.id === project.id || imported.name !== project.name) throw Error('Export readback mismatch');
            chrome.webview.postMessage({type:'smokeStage', stage:'survey stored, exported and parsed for import'});
            const scan = {scannedAt:new Date().toISOString(), networks:[{ssid:'Test Wi-Fi', bssid:'02:11:22:33:44:55',
                band:'2.4', channel:6, rssi:-54, centerMHz:2437, widthMHz:20, phyModes:['n'], security:'Protected'}]};
            scan.networks.push({...scan.networks[0], ssid:'Test Wi-Fi 2', bssid:'02:11:22:33:44:66',
                channel:11, centerMHz:2462, rssi:-70});
            const host = AtlasGraphHost.create({
                model: () => ({contextId:'smoke', contextLabel:'desktop transport', scan}),
                command: (kind, action) => { if (kind === 'channel' && action === 'rescan') chrome.webview.postMessage({type:'smokePassed'}); },
                closed: () => {}, error: error => chrome.webview.postMessage({type:'smokeFail', error})
            });
            await host.open('channel');
        })().catch(e => chrome.webview.postMessage({type:'smokeFail', error:String(e)}));";

        private const string SmokeGraph = @"void (async () => {
            for (let i=0; i<100; i++) {
                if (window.opener && document.querySelector('#context')?.textContent === 'desktop transport' && document.querySelector('.rc-channel-plot svg .rc-trace')) {
                    const details = document.querySelector('.rc-networks');
                    details.open = true;
                    if (!details.querySelector('tbody tr')) {
                        await new Promise(r => setTimeout(r, 100));
                        continue;
                    }
                    const heading = details.querySelector('[data-sort-key=channel]');
                    const channels = () => [...details.querySelectorAll('tbody tr')].map(row => row.cells[heading.parentElement.cellIndex].textContent).join(',');
                    heading.click();
                    if (channels() !== '6,11') throw Error('Ascending channel sort failed');
                    heading.click();
                    if (channels() !== '11,6') throw Error('Descending channel sort failed');
                    chrome.webview.postMessage({type:'smokeStage', stage:'sorted AP table by channel in both directions'});
                    document.querySelector('#once').click();
                    return;
                }
                await new Promise(r => setTimeout(r, 100));
            }
            throw Error('Graph window state: opener=' + Boolean(window.opener) +
                ', context=' + document.querySelector('#context')?.textContent +
                ', plot=' + Boolean(document.querySelector('.rc-channel-plot svg')));
        })().catch(e => chrome.webview.postMessage({type:'smokeFail', error:String(e)}));";
    }
}
