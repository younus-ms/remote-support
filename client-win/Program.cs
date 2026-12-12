using System;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace RemoteSupport
{
    internal static class Program
    {
        [STAThread]
        static void Main()
        {
            ApplicationConfiguration.Initialize();

            // one instance only: two clients would fight over the session code
            using var mutex = new System.Threading.Mutex(true, "RemoteSupportClientSingleInstance", out bool isNew);
            if (!isNew)
            {
                MessageBox.Show("RemoteSupport is already running.", "RemoteSupport");
                return;
            }

            Application.ThreadException += (s, e) =>
                MessageBox.Show(e.Exception.Message, "RemoteSupport");

            var settings = AppSettings.Load();
            Application.Run(new MainForm(settings));
        }
    }
}
