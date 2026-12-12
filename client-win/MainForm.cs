using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace RemoteSupport
{
    /// <summary>
    /// Settings persisted next to the program in settings.json.
    /// </summary>
    public sealed class AppSettings
    {
        public string ServerUrl { get; set; } = "ws://localhost:4100/ws";
        public string Lang { get; set; } = "ar";
        public int MaxWidth { get; set; } = 1280;
        public int Fps { get; set; } = 8;
        public bool AllowView { get; set; } = true;
        public bool AllowControl { get; set; } = true;
        public bool AllowClipboard { get; set; } = true;
        public bool AllowFiles { get; set; } = true;

        static string Dir => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "RemoteSupport");
        static string FilePath => Path.Combine(Dir, "settings.json");

        public static AppSettings Load()
        {
            try
            {
                if (File.Exists(FilePath))
                {
                    var s = JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(FilePath));
                    if (s != null) return s;
                }
            }
            catch (Exception)
            {
                // a broken settings file must not stop the program
            }
            return new AppSettings();
        }

        public void Save()
        {
            try
            {
                Directory.CreateDirectory(Dir);
                File.WriteAllText(FilePath, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
            }
            catch (Exception)
            {
                // ignore: settings are a convenience, not a requirement
            }
        }
    }

    public sealed class MainForm : Form
    {
        readonly AppSettings _settings;
        readonly RelayClient _relay = new RelayClient();
        readonly ScreenCapture _capture = new ScreenCapture();
        readonly InputInjector _input = new InputInjector();

        string _code = "----";
        string _sessionId;
        bool _live;
        string _techName = "";
        DateTime _liveSince;
        int _frames;
        long _bytes;
        int _fps;
        readonly List<string> _eventLines = new List<string>();
        CancellationTokenSource _streamCts;
        System.Windows.Forms.Timer _clock;
        System.Windows.Forms.Timer _reconnect;

        Label _statusLabel;
        Label _codeLabel;
        Label _liveLabel;
        Label _techLabel;
        Label _timerLabel;
        Label _statsLabel;
        GroupBox _permBox;
        CheckBox _cbView, _cbControl, _cbClipboard, _cbFiles;
        Button _endButton;
        ListBox _events;
        Panel _livePanel;
        MemoryStream _incomingFile;
        string _incomingName;

        public MainForm(AppSettings settings)
        {
            _settings = settings;
            L.Lang = settings.Lang;
            BuildUi();
            ApplyLanguage();
            _ = ConnectLoopAsync();
        }

        // ------------------------------------------------------------------ UI
        void BuildUi()
        {
            Text = "RemoteSupport";
            Width = 620;
            Height = 640;
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(560, 560);
            Font = new Font("Segoe UI", 10f);
            BackColor = Color.FromArgb(245, 247, 249);

            var menu = new MenuStrip();
            var mSession = new ToolStripMenuItem(L.S("menu_session"));
            var mNew = new ToolStripMenuItem(L.S("menu_new_code"));
            mNew.Click += (s, e) => RestartSession();
            var mEnd = new ToolStripMenuItem(L.S("menu_end"));
            mEnd.Click += async (s, e) => await EndSessionAsync("client-ended");
            var mExit = new ToolStripMenuItem(L.S("menu_exit"));
            mExit.Click += (s, e) => Close();
            mSession.DropDownItems.Add(mNew);
            mSession.DropDownItems.Add(mEnd);
            mSession.DropDownItems.Add(new ToolStripSeparator());
            mSession.DropDownItems.Add(mExit);

            var mSettings = new ToolStripMenuItem(L.S("menu_settings"));
            var mServer = new ToolStripMenuItem(L.S("menu_server"));
            mServer.Click += (s, e) => ChangeServer();
            var mQuality = new ToolStripMenuItem(L.S("menu_quality"));
            var qLow = new ToolStripMenuItem(L.S("menu_quality_low"));
            qLow.Click += (s, e) => SetQuality(960);
            var qMed = new ToolStripMenuItem(L.S("menu_quality_med"));
            qMed.Click += (s, e) => SetQuality(1280);
            var qHigh = new ToolStripMenuItem(L.S("menu_quality_high"));
            qHigh.Click += (s, e) => SetQuality(1920);
            mQuality.DropDownItems.Add(qLow);
            mQuality.DropDownItems.Add(qMed);
            mQuality.DropDownItems.Add(qHigh);

            var mLang = new ToolStripMenuItem(L.S("menu_lang"));
            var lAr = new ToolStripMenuItem(L.S("menu_lang_ar"));
            lAr.Click += (s, e) => SetLanguage("ar");
            var lEn = new ToolStripMenuItem(L.S("menu_lang_en"));
            lEn.Click += (s, e) => SetLanguage("en");
            mLang.DropDownItems.Add(lAr);
            mLang.DropDownItems.Add(lEn);

            mSettings.DropDownItems.Add(mServer);
            mSettings.DropDownItems.Add(mQuality);
            mSettings.DropDownItems.Add(mLang);

            var mHelp = new ToolStripMenuItem(L.S("menu_help"));
            var mLogs = new ToolStripMenuItem(L.S("menu_logs"));
            mLogs.Click += (s, e) => OpenLogFolder();
            var mAbout = new ToolStripMenuItem(L.S("menu_about"));
            mAbout.Click += (s, e) => MessageBox.Show(this, L.S("about_text"), L.S("menu_about"));
            mHelp.DropDownItems.Add(mLogs);
            mHelp.DropDownItems.Add(mAbout);

            menu.Items.Add(mSession);
            menu.Items.Add(mSettings);
            menu.Items.Add(mHelp);
            MainMenuStrip = menu;
            Controls.Add(menu);

            var root = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1,
                RowCount = 6,
                Padding = new Padding(14),
            };
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            Controls.Add(root);

            var header = new Panel { Dock = DockStyle.Top, Height = 46 };
            var title = new Label
            {
                Text = L.S("app"),
                Font = new Font("Segoe UI", 15f, FontStyle.Bold),
                AutoSize = true,
                Location = new Point(0, 0),
            };
            _statusLabel = new Label
            {
                Text = L.S("status_connecting"),
                AutoSize = false,
                Width = 210,
                Height = 26,
                TextAlign = ContentAlignment.MiddleCenter,
                BackColor = Color.FromArgb(224, 229, 234),
                Location = new Point(0, 12),
            };
            header.Controls.Add(title);
            header.Controls.Add(_statusLabel);
            header.Resize += (s, e) => _statusLabel.Left = Math.Max(title.Right + 12, header.Width - _statusLabel.Width);
            root.Controls.Add(header, 0, 0);

            var codePanel = new Panel { Dock = DockStyle.Top, Height = 120, BackColor = Color.White, Padding = new Padding(12) };
            var codeCaption = new Label { Text = L.S("code_label"), AutoSize = true, ForeColor = Color.FromArgb(90, 105, 120), Location = new Point(12, 8) };
            _codeLabel = new Label
            {
                Text = "----",
                Font = new Font("Consolas", 30f, FontStyle.Bold),
                AutoSize = true,
                ForeColor = Color.FromArgb(16, 110, 100),
                Location = new Point(10, 30),
            };
            var copyButton = new Button { Text = L.S("copy"), AutoSize = true, Location = new Point(12, 88) };
            copyButton.Click += (s, e) =>
            {
                try
                {
                    Clipboard.SetText(_code);
                    AddEvent("code copied");
                }
                catch (Exception)
                {
                    // clipboard can be busy
                }
            };
            var hint = new Label { Text = L.S("code_hint"), AutoSize = false, Height = 40, ForeColor = Color.FromArgb(90, 105, 120), Location = new Point(120, 88), Width = 420 };
            codePanel.Controls.Add(codeCaption);
            codePanel.Controls.Add(_codeLabel);
            codePanel.Controls.Add(copyButton);
            codePanel.Controls.Add(hint);
            root.Controls.Add(codePanel, 0, 1);

            _livePanel = new Panel { Dock = DockStyle.Top, Height = 76, BackColor = Color.FromArgb(253, 235, 235), Visible = false };
            _liveLabel = new Label { Text = L.S("live_warning"), AutoSize = false, Width = 520, Height = 22, ForeColor = Color.FromArgb(150, 30, 30), Location = new Point(12, 8) };
            _techLabel = new Label { Text = "", AutoSize = true, Location = new Point(12, 32) };
            _timerLabel = new Label { Text = "00:00", AutoSize = true, Font = new Font("Consolas", 11f, FontStyle.Bold), Location = new Point(12, 52) };
            _statsLabel = new Label { Text = "", AutoSize = true, Location = new Point(120, 52), ForeColor = Color.FromArgb(90, 105, 120) };
            _endButton = new Button
            {
                Text = L.S("end"),
                BackColor = Color.FromArgb(200, 50, 50),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Width = 140,
                Height = 38,
                Location = new Point(430, 18),
            };
            _endButton.Click += async (s, e) => await EndSessionAsync("client-ended");
            _livePanel.Controls.Add(_liveLabel);
            _livePanel.Controls.Add(_techLabel);
            _livePanel.Controls.Add(_timerLabel);
            _livePanel.Controls.Add(_statsLabel);
            _livePanel.Controls.Add(_endButton);
            root.Controls.Add(_livePanel, 0, 2);

            _permBox = new GroupBox { Text = L.S("perms"), Dock = DockStyle.Top, Height = 132, Padding = new Padding(10) };
            _cbView = new CheckBox { Text = L.S("perm_view"), Checked = _settings.AllowView, AutoSize = true, Location = new Point(14, 26) };
            _cbControl = new CheckBox { Text = L.S("perm_control"), Checked = _settings.AllowControl, AutoSize = true, Location = new Point(14, 52) };
            _cbClipboard = new CheckBox { Text = L.S("perm_clipboard"), Checked = _settings.AllowClipboard, AutoSize = true, Location = new Point(14, 78) };
            _cbFiles = new CheckBox { Text = L.S("perm_files"), Checked = _settings.AllowFiles, AutoSize = true, Location = new Point(14, 104) };
            _permBox.Controls.Add(_cbView);
            _permBox.Controls.Add(_cbControl);
            _permBox.Controls.Add(_cbClipboard);
            _permBox.Controls.Add(_cbFiles);
            root.Controls.Add(_permBox, 0, 3);

            var eventsBox = new GroupBox { Text = L.S("events"), Dock = DockStyle.Fill, Padding = new Padding(8) };
            _events = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false, Font = new Font("Consolas", 9f) };
            eventsBox.Controls.Add(_events);
            root.Controls.Add(eventsBox, 0, 4);

            var footer = new Label
            {
                Text = "",
                AutoSize = false,
                Dock = DockStyle.Bottom,
                Height = 22,
                ForeColor = Color.FromArgb(120, 135, 150),
                TextAlign = ContentAlignment.MiddleLeft,
            };
            footer.Name = "footer";
            root.Controls.Add(footer, 0, 5);

            _clock = new System.Windows.Forms.Timer { Interval = 500 };
            _clock.Tick += (s, e) =>
            {
                if (!_live) return;
                var span = DateTime.Now - _liveSince;
                _timerLabel.Text = $"{(int)span.TotalMinutes:00}:{span.Seconds:00}";
                _statsLabel.Text = $"{_fps} {L.S("fps")} • {_bytes / 1024} KB";
            };
            _clock.Start();
        }

        void ApplyLanguage()
        {
            L.Lang = _settings.Lang;
            bool rtl = _settings.Lang != "en";
            RightToLeft = rtl ? RightToLeft.Yes : RightToLeft.No;
            RightToLeftLayout = rtl;
            Refresh();
        }

        void SetLanguage(string lang)
        {
            _settings.Lang = lang;
            _settings.Save();
            // rebuild the window so every string picks up the new language
            Hide();
            var next = new MainForm(_settings);
            next.Show();
            Close();
        }

        void SetQuality(int width)
        {
            _settings.MaxWidth = width;
            _settings.Save();
            _capture.MaxWidth = width;
            AddEvent("quality width = " + width);
        }

        void ChangeServer()
        {
            var input = Prompt.Show(L.S("server_prompt"), _settings.ServerUrl);
            if (string.IsNullOrWhiteSpace(input)) return;
            _settings.ServerUrl = input.Trim();
            _settings.Save();
            AddEvent("server = " + _settings.ServerUrl);
            RestartSession();
        }

        void OpenLogFolder()
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "RemoteSupport", "logs");
            Directory.CreateDirectory(dir);
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo { FileName = dir, UseShellExecute = true });
        }

        // -------------------------------------------------------------- logging
        void AddEvent(string text)
        {
            var line = DateTime.Now.ToString("HH:mm:ss") + "  " + text;
            _eventLines.Add(line);
            if (_eventLines.Count > 200) _eventLines.RemoveAt(0);
            if (_events.InvokeRequired)
            {
                _events.BeginInvoke(new Action(() =>
                {
                    _events.Items.Clear();
                    _events.Items.AddRange(_eventLines.ToArray());
                    _events.TopIndex = Math.Max(0, _events.Items.Count - 1);
                }));
            }
            else
            {
                _events.Items.Clear();
                _events.Items.AddRange(_eventLines.ToArray());
                _events.TopIndex = Math.Max(0, _events.Items.Count - 1);
            }
            WriteLogLine(text);
        }

        void WriteLogLine(string text)
        {
            try
            {
                var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "RemoteSupport", "logs");
                Directory.CreateDirectory(dir);
                var file = Path.Combine(dir, "client-" + DateTime.Now.ToString("yyyy-MM-dd") + ".jsonl");
                var rec = JsonSerializer.Serialize(new
                {
                    ts = DateTime.UtcNow.ToString("o"),
                    @event = "client.event",
                    severity = "info",
                    actor = "client",
                    session = _sessionId ?? "",
                    detail = new { text },
                });
                File.AppendAllText(file, rec + Environment.NewLine);
            }
            catch (Exception)
            {
                // logging must never break the app
            }
        }

        // ------------------------------------------------------------ connection
        async Task ConnectLoopAsync()
        {
            while (!IsDisposed)
            {
                try
                {
                    SetStatus(L.S("status_connecting"), Color.FromArgb(224, 229, 234));
                    await _relay.ConnectAsync(_settings.ServerUrl, CancellationToken.None);
                    await _relay.SendJsonAsync(new
                    {
                        t = "client:hello",
                        name = Environment.MachineName,
                        machine = Environment.MachineName + " / " + Environment.UserName,
                        os = Environment.OSVersion.VersionString,
                        version = "1.0.0",
                        caps = new
                        {
                            view = _settings.AllowView,
                            control = _settings.AllowControl,
                            clipboard = _settings.AllowClipboard,
                            files = _settings.AllowFiles,
                        },
                    });
                    AddEvent("connected to " + _settings.ServerUrl);
                    break;
                }
                catch (Exception ex)
                {
                    AddEvent("connect failed: " + ex.Message);
                    SetStatus(L.S("status_offline"), Color.FromArgb(253, 220, 220));
                    await Task.Delay(4000);
                }
            }
        }

        void SetStatus(string text, Color color)
        {
            if (_statusLabel.InvokeRequired)
            {
                _statusLabel.BeginInvoke(new Action(() => SetStatus(text, color)));
                return;
            }
            _statusLabel.Text = text;
            _statusLabel.BackColor = color;
        }

        void RestartSession()
        {
            _relay.Dispose();
            _live = false;
            ShowLive(false);
            _ = ConnectLoopAsync();
        }

        // -------------------------------------------------------------- messages
        public void HandleMessage(string json)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                if (!root.TryGetProperty("t", out var tProp)) return;
                var t = tProp.GetString();
                switch (t)
                {
                    case "server:hello":
                        break;

                    case "client:welcome":
                        _sessionId = root.GetProperty("sessionId").GetString();
                        _code = root.GetProperty("code").GetString();
                        SetCode(_code);
                        if (root.TryGetProperty("settings", out var st) && st.TryGetProperty("frameFps", out var fps))
                        {
                            _fps = fps.GetInt32();
                            _settings.Fps = Math.Max(1, _fps);
                        }
                        _capture.MaxWidth = _settings.MaxWidth;
                        SetStatus(L.S("status_waiting"), Color.FromArgb(224, 240, 230));
                        AddEvent("session created " + _code);
                        break;

                    case "client:request":
                        ShowApproval(root);
                        break;

                    case "client:live":
                        OnLive(root);
                        break;

                    case "client:denied":
                        AddEvent("request denied");
                        SetStatus(L.S("status_waiting"), Color.FromArgb(224, 240, 230));
                        break;

                    case "client:end":
                        _live = false;
                        StopStreaming();
                        ShowLive(false);
                        SetStatus(L.S("status_waiting"), Color.FromArgb(224, 240, 230));
                        AddEvent("session ended: " + root.GetProperty("reason").GetString());
                        RestartSession();
                        break;

                    case "client:input":
                        ApplyInput(root);
                        break;

                    case "client:clipboard":
                        try
                        {
                            Clipboard.SetText(root.GetProperty("text").GetString() ?? "");
                            AddEvent("clipboard text received");
                        }
                        catch (Exception)
                        {
                            AddEvent("clipboard set failed");
                        }
                        break;

                    case "client:file-start":
                        _incomingName = SanitizeFileName(root.GetProperty("name").GetString());
                        _incomingFile = new MemoryStream();
                        AddEvent("incoming file " + _incomingName);
                        break;

                    case "client:file-chunk":
                        if (_incomingFile != null && root.TryGetProperty("data", out var dataEl))
                        {
                            var bytes = Convert.FromBase64String(dataEl.GetString() ?? "");
                            _incomingFile.Write(bytes, 0, bytes.Length);
                        }
                        break;

                    case "client:file-end":
                        SaveIncomingFile();
                        break;

                    case "client:billing":
                        break;

                    case "client:warning":
                        AddEvent("warning: " + root.GetProperty("code").GetString());
                        break;
                }
            }
            catch (Exception ex)
            {
                AddEvent("message error: " + ex.Message);
            }
        }

        static string SanitizeFileName(string name)
        {
            var invalid = Path.GetInvalidFileNameChars();
            var clean = new string((name ?? "file").Where(c => Array.IndexOf(invalid, c) < 0).ToArray());
            if (string.IsNullOrWhiteSpace(clean)) clean = "file";
            return clean.Length > 120 ? clean.Substring(0, 120) : clean;
        }

        void SaveIncomingFile()
        {
            if (_incomingFile == null) return;
            try
            {
                var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads", "RemoteSupport");
                Directory.CreateDirectory(dir);
                var target = Path.Combine(dir, _incomingName);
                int n = 1;
                while (File.Exists(target))
                {
                    target = Path.Combine(dir, Path.GetFileNameWithoutExtension(_incomingName) + " (" + n++ + ")" + Path.GetExtension(_incomingName));
                }
                File.WriteAllBytes(target, _incomingFile.ToArray());
                AddEvent("file saved: " + target);
            }
            catch (Exception ex)
            {
                AddEvent("file save failed: " + ex.Message);
            }
            finally
            {
                _incomingFile.Dispose();
                _incomingFile = null;
            }
        }

        void SetCode(string code)
        {
            if (_codeLabel.InvokeRequired)
            {
                _codeLabel.BeginInvoke(new Action(() => _codeLabel.Text = code));
                return;
            }
            _codeLabel.Text = code;
        }

        // ------------------------------------------------------------- approval
        void ShowApproval(JsonElement root)
        {
            var requestId = root.GetProperty("requestId").GetString();
            var tech = root.GetProperty("tech");
            var name = tech.GetProperty("name").GetString();
            var ip = tech.GetProperty("ip").GetString();
            int expires = root.TryGetProperty("expiresIn", out var ex) ? ex.GetInt32() : 30;

            BeginInvoke(new Action(async () =>
            {
                using var dialog = new ApprovalDialog(name, ip, expires);
                var result = dialog.ShowDialog(this);
                await _relay.SendJsonAsync(new
                {
                    t = "client:decision",
                    requestId,
                    approve = result == DialogResult.Yes,
                    perms = new
                    {
                        view = _cbView.Checked,
                        control = _cbControl.Checked,
                        clipboard = _cbClipboard.Checked,
                        files = _cbFiles.Checked,
                    },
                });
                AddEvent((result == DialogResult.Yes ? "approved " : "denied ") + name + " @ " + ip);
            }));
        }

        void OnLive(JsonElement root)
        {
            _live = true;
            _liveSince = DateTime.Now;
            var tech = root.GetProperty("tech");
            _techName = tech.GetProperty("name").GetString();
            var perms = root.GetProperty("perms");
            bool canView = perms.GetProperty("view").GetBoolean();

            BeginInvoke(new Action(() =>
            {
                ShowLive(true);
                _techLabel.Text = L.S("live_with", _techName);
                SetStatus(L.S("status_live"), Color.FromArgb(210, 245, 240));
                AddEvent("technician connected: " + _techName);
            }));

            if (canView) StartStreaming();
        }

        void ShowLive(bool on)
        {
            if (_livePanel.InvokeRequired)
            {
                _livePanel.BeginInvoke(new Action(() => ShowLive(on)));
                return;
            }
            _livePanel.Visible = on;
            _permBox.Enabled = !on;
        }

        // ------------------------------------------------------------- streaming
        void StartStreaming()
        {
            StopStreaming();
            _streamCts = new CancellationTokenSource();
            var token = _streamCts.Token;
            _capture.Reset();
            _frames = 0;
            _bytes = 0;

            Task.Run(async () =>
            {
                int fps = Math.Max(1, Math.Min(20, _settings.Fps));
                int delay = 1000 / fps;
                uint seq = 0;
                var statsAt = DateTime.UtcNow;
                int statsFrames = 0;
                while (!token.IsCancellationRequested && _live)
                {
                    var started = Environment.TickCount64;
                    try
                    {
                        var png = _capture.Capture(out int w, out int h, out bool changed);
                        if (changed && png != null)
                        {
                            var frame = new byte[8 + png.Length];
                            frame[0] = (byte)(seq >> 24); frame[1] = (byte)(seq >> 16); frame[2] = (byte)(seq >> 8); frame[3] = (byte)seq;
                            frame[4] = (byte)(w >> 8); frame[5] = (byte)w;
                            frame[6] = (byte)(h >> 8); frame[7] = (byte)h;
                            Buffer.BlockCopy(png, 0, frame, 8, png.Length);
                            await _relay.SendBinaryAsync(frame);
                            seq++;
                            _frames++;
                            _bytes += frame.Length;
                            statsFrames++;
                        }
                    }
                    catch (Exception ex)
                    {
                        AddEvent("capture error: " + ex.Message);
                    }

                    if ((DateTime.UtcNow - statsAt).TotalSeconds >= 1)
                    {
                        _fps = statsFrames;
                        await _relay.SendJsonAsync(new { t = "client:stats", fps = statsFrames, kbps = (_bytes / Math.Max(1, (long)(DateTime.UtcNow - statsAt).TotalSeconds)) / 128 });
                        statsFrames = 0;
                        statsAt = DateTime.UtcNow;
                    }

                    int spent = (int)(Environment.TickCount64 - started);
                    int wait = delay - spent;
                    if (wait > 0) await Task.Delay(wait, token).ContinueWith(_ => { });
                }
            }, token);
        }

        void StopStreaming()
        {
            try
            {
                _streamCts?.Cancel();
                _streamCts?.Dispose();
            }
            catch (Exception)
            {
                // ignore
            }
            _streamCts = null;
        }

        // ----------------------------------------------------------------- input
        void ApplyInput(JsonElement root)
        {
            if (!root.TryGetProperty("evs", out var evs)) return;
            foreach (var ev in evs.EnumerateArray())
            {
                if (!ev.TryGetProperty("type", out var typeEl)) continue;
                var type = typeEl.GetString();
                if (type == "mouse")
                {
                    var action = ev.GetProperty("action").GetString();
                    double x = ev.TryGetProperty("x", out var xe) ? xe.GetDouble() : 0;
                    double y = ev.TryGetProperty("y", out var ye) ? ye.GetDouble() : 0;
                    if (action == "move") _input.MouseMove(x, y);
                    else if (action == "down" || action == "up")
                        _input.MouseButton(action, x, y, ev.TryGetProperty("button", out var b) ? b.GetInt32() : 0);
                    else if (action == "wheel")
                        _input.MouseWheel(x, y, ev.TryGetProperty("delta", out var d) ? d.GetDouble() : 0);
                }
                else if (type == "key")
                {
                    var action = ev.GetProperty("action").GetString();
                    var key = ev.TryGetProperty("key", out var k) ? k.GetString() : "";
                    var code = ev.TryGetProperty("code", out var c) ? c.GetString() : "";
                    _input.Key(
                        key,
                        code,
                        action == "down",
                        ev.TryGetProperty("ctrl", out var ct) && ct.GetBoolean(),
                        ev.TryGetProperty("alt", out var al) && al.GetBoolean(),
                        ev.TryGetProperty("shift", out var sh) && sh.GetBoolean(),
                        ev.TryGetProperty("meta", out var me) && me.GetBoolean());
                }
                else if (type == "text")
                {
                    _input.TypeText(ev.GetProperty("text").GetString() ?? "");
                }
            }
        }

        async Task EndSessionAsync(string reason)
        {
            await _relay.SendJsonAsync(new { t = "client:end", reason });
            _live = false;
            StopStreaming();
            ShowLive(false);
            SetStatus(L.S("status_waiting"), Color.FromArgb(224, 240, 230));
            AddEvent("session ended by you");
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            _live = false;
            StopStreaming();
            _capture.Dispose();
            _relay.Dispose();
            base.OnFormClosing(e);
        }
    }

    /// <summary>Small modal shown when a technician asks to connect.</summary>
    public sealed class ApprovalDialog : Form
    {
        readonly System.Windows.Forms.Timer _timer = new System.Windows.Forms.Timer { Interval = 1000 };
        int _left;

        public ApprovalDialog(string techName, string ip, int seconds)
        {
            _left = Math.Max(5, seconds);
            Text = L.S("approve_title");
            Width = 520;
            Height = 260;
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            Font = new Font("Segoe UI", 10f);

            var body = new Label
            {
                Text = L.S("approve_body", techName, ip),
                AutoSize = false,
                Width = 470,
                Height = 60,
                Location = new Point(18, 18),
            };
            var note = new Label
            {
                Text = L.S("approve_note"),
                AutoSize = false,
                Width = 470,
                Height = 40,
                ForeColor = Color.FromArgb(100, 115, 130),
                Location = new Point(18, 78),
            };
            var countdown = new Label
            {
                Text = _left + "s",
                AutoSize = true,
                ForeColor = Color.FromArgb(170, 110, 20),
                Location = new Point(18, 122),
            };
            var yes = new Button { Text = L.S("approve_yes"), Width = 130, Height = 38, Location = new Point(18, 160), BackColor = Color.FromArgb(24, 169, 153), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
            var no = new Button { Text = L.S("approve_no"), Width = 130, Height = 38, Location = new Point(160, 160), BackColor = Color.FromArgb(200, 50, 50), ForeColor = Color.White, FlatStyle = FlatStyle.Flat };

            yes.Click += (s, e) =>
            {
                DialogResult = DialogResult.Yes;
                Close();
            };
            no.Click += (s, e) =>
            {
                DialogResult = DialogResult.No;
                Close();
            };

            _timer.Tick += (s, e) =>
            {
                _left--;
                countdown.Text = _left + "s";
                if (_left <= 0)
                {
                    _timer.Stop();
                    DialogResult = DialogResult.No;
                    Close();
                }
            };
            _timer.Start();

            Controls.Add(body);
            Controls.Add(note);
            Controls.Add(countdown);
            Controls.Add(yes);
            Controls.Add(no);
            AcceptButton = yes;
            CancelButton = no;
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            _timer.Stop();
            _timer.Dispose();
            base.OnFormClosed(e);
        }
    }

    /// <summary>One-line text prompt (used for the server address).</summary>
    public static class Prompt
    {
        public static string Show(string label, string value)
        {
            using var form = new Form
            {
                Text = label,
                Width = 520,
                Height = 160,
                StartPosition = FormStartPosition.CenterParent,
                FormBorderStyle = FormBorderStyle.FixedDialog,
                MaximizeBox = false,
                MinimizeBox = false,
                Font = new Font("Segoe UI", 10f),
            };
            var box = new TextBox { Text = value, Left = 18, Top = 18, Width = 470 };
            var ok = new Button { Text = L.S("ok"), Left = 300, Top = 60, Width = 90, DialogResult = DialogResult.OK };
            var cancel = new Button { Text = L.S("cancel"), Left = 398, Top = 60, Width = 90, DialogResult = DialogResult.Cancel };
            form.Controls.Add(box);
            form.Controls.Add(ok);
            form.Controls.Add(cancel);
            form.AcceptButton = ok;
            form.CancelButton = cancel;
            return form.ShowDialog() == DialogResult.OK ? box.Text : null;
        }
    }
}
