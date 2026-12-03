"""Signal Atlas desktop window for Linux (GTK 3 and WebKitGTK)."""

import argparse
from contextlib import nullcontext
from pathlib import Path
import sys
import tempfile
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from local_server import DesktopServer

try:
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gio, GLib, Gtk, WebKit2
except (ImportError, ValueError):
    sys.exit("GTKを読み込めません。python3-gi、gir1.2-gtk-3.0、gir1.2-webkit2-4.1 をインストールしてください。")


GRAPH_TITLES = {"channel": "チャンネルの重なり", "signal": "SSID別の電波強度",
                "survey": "測定地点の電波強度", "link": "接続中Wi-Fiの電波強度"}


class Desktop(Gtk.Application):
    def __init__(self, smoke_dir=None):
        super().__init__(application_id="io.github.signalatlas.Desktop",
                         flags=Gio.ApplicationFlags.NON_UNIQUE if smoke_dir else Gio.ApplicationFlags.FLAGS_NONE)
        self.main = None
        self.server = None
        self.graphs = {}
        self.exit_code = 0
        self.smoke = None
        if smoke_dir:
            from smoke_test import SmokeTest
            self.smoke = SmokeTest(self, Path(smoke_dir))

    def do_activate(self):
        if self.main:
            self.main.present()
            return
        if self.smoke:
            data = self.smoke.directory / "data"
            cache = self.smoke.directory / "cache"
        else:
            data = Path(GLib.get_user_data_dir()) / "signal-atlas"
            cache = Path(GLib.get_user_cache_dir()) / "signal-atlas"
        try:
            self.server = DesktopServer(data)
        except (OSError, ValueError) as error:
            self.exit_code = 1
            if self.smoke:
                self.smoke.fail(str(error))
                return
            dialog = Gtk.MessageDialog(message_type=Gtk.MessageType.ERROR, buttons=Gtk.ButtonsType.CLOSE,
                                       text="Signal Atlas のローカル画面を起動できません。")
            dialog.format_secondary_text(str(error))
            dialog.run()
            dialog.destroy()
            self.quit()
            return
        manager = WebKit2.WebsiteDataManager(base_data_directory=str(data / "webkit"),
                                             base_cache_directory=str(cache / "webkit"))
        manager.set_network_proxy_settings(WebKit2.NetworkProxyMode.NO_PROXY, None)
        context = WebKit2.WebContext.new_with_website_data_manager(manager)
        context.connect("download-started", self.download_started)
        self.view = WebKit2.WebView.new_with_context(context)
        self.view.get_settings().set_javascript_can_open_windows_automatically(True)
        self.main = self.make_window(self.view, None)
        self.view.connect("create", self.new_graph)
        self.main.connect("destroy", self.close_graphs)
        if self.smoke:
            self.smoke.watch(self.view, None)
        self.main.show_all()
        self.view.load_uri(self.server.origin + self.server.bootstrap_path)

    def make_window(self, view, kind):
        window = Gtk.ApplicationWindow(application=self)
        window.set_title(GRAPH_TITLES[kind] + " · Signal Atlas" if kind else "Signal Atlas")
        window.set_default_size(900 if kind else 1200, 630 if kind else 800)
        window.set_icon_name("signal-atlas")
        window.add(view)
        view.connect("decide-policy", self.navigation, kind)
        view.connect("close", lambda *_: window.destroy())
        return window

    def graph_kind(self, uri):
        for kind in GRAPH_TITLES:
            if uri == self.server.origin + "/graph-window.html#" + kind:
                return kind
        return None

    def new_graph(self, view, action):
        kind = self.graph_kind(action.get_request().get_uri())
        if not kind:
            return None
        if kind in self.graphs:
            self.graphs[kind].present()
            return None
        child = WebKit2.WebView.new_with_related_view(view)
        window = self.make_window(child, kind)
        self.graphs[kind] = window
        window.connect("destroy", lambda *_: self.graphs.pop(kind, None))
        child.connect("ready-to-show", lambda *_: window.show_all())
        if self.smoke:
            self.smoke.watch(child, kind)
        return child

    def navigation(self, view, decision, policy_type, kind):
        if policy_type not in (WebKit2.PolicyDecisionType.NAVIGATION_ACTION,
                               WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION):
            return False
        uri = decision.get_navigation_action().get_request().get_uri()
        if policy_type == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION:
            allowed = not kind and self.graph_kind(uri)
        elif not kind and uri.startswith("blob:" + self.server.origin + "/"):
            decision.download()
            return True
        elif kind:
            allowed = self.graph_kind(uri) == kind or uri == "about:blank"
        else:
            url = urlsplit(uri)
            allowed = (url.scheme == "http" and url.netloc == self.server.authority and
                       url.path in ("/", "/index.html", self.server.bootstrap_path))
        if not allowed:
            decision.ignore()
            return True
        return False

    def close_graphs(self, *_):
        for window in list(self.graphs.values()):
            window.destroy()

    def download_started(self, context, download):
        uri = download.get_request().get_uri()
        if not uri.startswith("blob:" + self.server.origin + "/"):
            download.cancel()
            return
        download.connect("decide-destination", self.choose_destination)
        if self.smoke:
            download.connect("finished", self.smoke.download_finished)

    def choose_destination(self, download, suggested):
        if self.smoke:
            target = self.smoke.directory / "backup.json"
        else:
            chooser = Gtk.FileChooserNative.new("書き出し先を選択", self.main, Gtk.FileChooserAction.SAVE,
                                                "保存", "キャンセル")
            chooser.set_do_overwrite_confirmation(True)
            chooser.set_current_name(Path(suggested).name)
            result = chooser.run()
            target = Path(chooser.get_filename()) if result == Gtk.ResponseType.ACCEPT else None
            chooser.destroy()
        if target:
            download.set_allow_overwrite(True)
            download.set_destination(target.as_uri())
        else:
            download.cancel()
        return True

    def do_shutdown(self):
        if self.server:
            self.server.stop()
        Gtk.Application.do_shutdown(self)


def main():
    parser = argparse.ArgumentParser(description="Signal Atlas Wi-Fi調査デスクトップ")
    parser.add_argument("--smoke-test", action="store_true", help="一時プロファイルで起動と書き出しを検証する")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="signal-atlas-test-") if args.smoke_test else nullcontext() as temp:
        desktop = Desktop(temp)
        status = desktop.run([sys.argv[0]])
        return status or desktop.exit_code


if __name__ == "__main__":
    sys.exit(main())
