using System;
using System.Windows.Forms;

namespace SignalAtlas
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            bool smokeTest = args.Length == 1 && args[0] == "--smoke-test";
            ApplicationConfiguration.Initialize();
            return DesktopHost.Run(smokeTest);
        }
    }
}
