using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace RemoteSupport
{
    /// <summary>
    /// Injects the technician's mouse and keyboard events into this Windows session.
    ///
    /// Coordinates arrive normalised (0..1) so the technician console does not
    /// need to know the client's screen resolution; they are mapped onto the
    /// whole virtual desktop (all monitors).
    ///
    /// Typed characters are sent as Unicode key events, which types the right
    /// character whatever the keyboard layout is (including Arabic). Special
    /// keys (Enter, Backspace, arrows, function keys) are sent as virtual keys.
    /// </summary>
    public sealed class InputInjector
    {
        [StructLayout(LayoutKind.Sequential)]
        struct INPUT
        {
            public uint type;
            public MOUSEINPUT mi;
            public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        const uint INPUT_MOUSE = 0;
        const uint INPUT_KEYBOARD = 1;
        const uint MOUSEEVENTF_MOVE = 0x0001;
        const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        const uint MOUSEEVENTF_LEFTUP = 0x0004;
        const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
        const uint MOUSEEVENTF_RIGHTUP = 0x0010;
        const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
        const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
        const uint MOUSEEVENTF_WHEEL = 0x0800;
        const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
        const uint KEYEVENTF_KEYUP = 0x0002;
        const uint KEYEVENTF_UNICODE = 0x0004;
        const uint KEYEVENTF_EXTENDEDKEY = 0x0001;

        [DllImport("user32.dll", SetLastError = true)]
        static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        static extern bool SetCursorPos(int x, int y);

        [DllImport("user32.dll")]
        static extern int GetSystemMetrics(int index);

        const int SM_XVIRTUALSCREEN = 76;
        const int SM_YVIRTUALSCREEN = 77;
        const int SM_CXVIRTUALSCREEN = 78;
        const int SM_CYVIRTUALSCREEN = 79;

        public static void VirtualScreen(out int x, out int y, out int w, out int h)
        {
            x = GetSystemMetrics(SM_XVIRTUALSCREEN);
            y = GetSystemMetrics(SM_YVIRTUALSCREEN);
            w = Math.Max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN));
            h = Math.Max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN));
        }

        public void MouseMove(double nx, double ny)
        {
            VirtualScreen(out int vx, out int vy, out int vw, out int vh);
            int px = vx + (int)Math.Round(Math.Min(1, Math.Max(0, nx)) * (vw - 1));
            int py = vy + (int)Math.Round(Math.Min(1, Math.Max(0, ny)) * (vh - 1));
            SetCursorPos(px, py);
        }

        public void MouseButton(string action, double nx, double ny, int button)
        {
            MouseMove(nx, ny);
            uint flag;
            if (button == 2) flag = action == "down" ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
            else if (button == 1) flag = action == "down" ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
            else flag = action == "down" ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
            SendMouse(flag, 0);
        }

        public void MouseWheel(double nx, double ny, double delta)
        {
            MouseMove(nx, ny);
            SendMouse(MOUSEEVENTF_WHEEL, (uint)(-Math.Sign(delta) * 120));
        }

        void SendMouse(uint flags, uint data)
        {
            var input = new INPUT
            {
                type = INPUT_MOUSE,
                mi = new MOUSEINPUT { dx = 0, dy = 0, mouseData = data, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero },
            };
            SendInput(1, new[] { input }, Marshal.SizeOf(typeof(INPUT)));
        }

        /// <summary>Types a string exactly as given, Unicode, any layout.</summary>
        public void TypeText(string text)
        {
            if (string.IsNullOrEmpty(text)) return;
            var inputs = new List<INPUT>();
            foreach (char ch in text)
            {
                inputs.Add(UnicodeKey(ch, false));
                inputs.Add(UnicodeKey(ch, true));
            }
            SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(INPUT)));
        }

        static INPUT UnicodeKey(char ch, bool up) => new INPUT
        {
            type = INPUT_KEYBOARD,
            ki = new KEYBDINPUT
            {
                wVk = 0,
                wScan = ch,
                dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0),
                time = 0,
                dwExtraInfo = IntPtr.Zero,
            },
        };

        static INPUT VirtualKey(ushort vk, bool up, bool extended) => new INPUT
        {
            type = INPUT_KEYBOARD,
            ki = new KEYBDINPUT
            {
                wVk = vk,
                wScan = 0,
                dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (extended ? KEYEVENTF_EXTENDEDKEY : 0),
                time = 0,
                dwExtraInfo = IntPtr.Zero,
            },
        };

        public void Key(string key, string code, bool down, bool ctrl, bool alt, bool shift, bool meta)
        {
            // Printable single characters: Unicode input handles layouts and Arabic.
            if (!string.IsNullOrEmpty(key) && key.Length == 1 && !ctrl && !alt && !meta)
            {
                if (down) TypeText(key);
                return;
            }

            bool extended = false;
            ushort vk = MapKey(key, code, out extended);
            if (vk == 0) return;

            var inputs = new List<INPUT>();
            if (down && ctrl) inputs.Add(VirtualKey(0x11, false, false)); // Ctrl
            if (down && alt) inputs.Add(VirtualKey(0x12, false, false));  // Alt
            if (down && shift) inputs.Add(VirtualKey(0x10, false, false)); // Shift
            inputs.Add(VirtualKey(vk, !down, extended));
            if (!down && shift) inputs.Add(VirtualKey(0x10, true, false));
            if (!down && alt) inputs.Add(VirtualKey(0x12, true, false));
            if (!down && ctrl) inputs.Add(VirtualKey(0x11, true, false));
            SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(INPUT)));
        }

        static ushort MapKey(string key, string code, out bool extended)
        {
            extended = false;
            switch (key)
            {
                case "Enter": return 0x0D;
                case "Backspace": return 0x08;
                case "Tab": return 0x09;
                case "Escape": return 0x1B;
                case "Delete": return 0x2E;
                case "Insert": return 0x2D;
                case "Home": return 0x24;
                case "End": return 0x23;
                case "PageUp": return 0x21;
                case "PageDown": return 0x22;
                case "ArrowLeft": extended = true; return 0x25;
                case "ArrowRight": extended = true; return 0x27;
                case "ArrowUp": extended = true; return 0x26;
                case "ArrowDown": extended = true; return 0x28;
                case "Control": return 0x11;
                case "Shift": return 0x10;
                case "Alt": return 0x12;
                case "Meta": return 0x5B;
                case "CapsLock": return 0x14;
                case "Space": return 0x20;
                case " ": return 0x20;
            }
            if (!string.IsNullOrEmpty(code))
            {
                if (code.StartsWith("F") && int.TryParse(code.Substring(1), out int f) && f >= 1 && f <= 24)
                    return (ushort)(0x70 + f - 1);
                if (code.StartsWith("Key") && code.Length == 4)
                    return (ushort)char.ToUpperInvariant(code[3]);
                if (code.StartsWith("Digit") && code.Length == 6)
                    return (ushort)('0' + (code[5] - '0'));
            }
            return 0;
        }
    }
}
