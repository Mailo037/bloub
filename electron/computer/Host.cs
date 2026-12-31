// The part of PC control that has to talk to Windows itself: windows, UI elements,
// mouse and keyboard. host.ps1 compiles and starts it, host.cjs speaks to it with
// one JSON object per line. It decides nothing. What Bloub may do is in control.cjs.
//
// Windows PowerShell 5.1 compiles this with the C# 5 compiler that is part of
// Windows: no string interpolation, no "?.", no expression bodies.
using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

namespace Bloub
{
    /// <summary>An error whose text goes to the model as it is.</summary>
    public class HostError : Exception
    {
        public readonly string Code;
        public HostError(string code, string message) : base(message) { Code = code; }
    }

    internal static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X; public int Y; }

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT
        {
            public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT
        {
            public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
        }

        // The mouse is the largest member, so it also sets the size SendInput expects.
        [StructLayout(LayoutKind.Explicit)]
        public struct INPUTUNION
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT { public uint type; public INPUTUNION u; }

        [StructLayout(LayoutKind.Sequential)]
        public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

        [StructLayout(LayoutKind.Sequential)]
        public struct WINDOWPLACEMENT
        {
            public int length; public int flags; public int showCmd; public POINT ptMin; public POINT ptMax; public RECT rcNormal;
        }

        public delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
        [DllImport("user32.dll")] public static extern IntPtr GetLastActivePopup(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
        [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);
        [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hwnd, int index);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr w, StringBuilder l, uint flags, uint ms, out IntPtr result);
        [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanEx(char ch, IntPtr layout);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
        [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)]
        public static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int length, out int needed);
        [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
        [DllImport("advapi32.dll")] public static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
        [DllImport("dwmapi.dll")] public static extern int DwmFlush();
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
    }

    /* ------------------------------------------------------------------ windows */

    internal class WindowInfo
    {
        public IntPtr Handle;
        public int Id;
        public string Title;
        public string ClassName;
        public uint Pid;
        public string Process;
        public bool Minimized;
        public bool Maximized;
        public bool Elevated;
        public bool Hung;
        public Native.RECT Rect;

        public Dictionary<string, object> ToJson()
        {
            var o = new Dictionary<string, object>();
            o["id"] = Id;
            o["title"] = Title;
            o["className"] = ClassName;
            o["pid"] = Pid;
            o["process"] = Process;
            o["minimized"] = Minimized;
            o["maximized"] = Maximized;
            o["elevated"] = Elevated;
            o["hung"] = Hung;
            o["rect"] = Json.Rect(Rect.Left, Rect.Top, Rect.Right - Rect.Left, Rect.Bottom - Rect.Top);
            return o;
        }
    }

    internal static class Json
    {
        public static Dictionary<string, object> Rect(double x, double y, double w, double h)
        {
            var o = new Dictionary<string, object>();
            o["x"] = (int)Math.Round(x);
            o["y"] = (int)Math.Round(y);
            o["width"] = (int)Math.Round(w);
            o["height"] = (int)Math.Round(h);
            return o;
        }

        public static string Text(Dictionary<string, object> args, string key)
        {
            object value;
            return args.TryGetValue(key, out value) && value != null ? Convert.ToString(value) : "";
        }

        public static int Int(Dictionary<string, object> args, string key, int fallback)
        {
            object value;
            if (!args.TryGetValue(key, out value) || value == null) return fallback;
            return (int)Math.Round(Convert.ToDouble(value, System.Globalization.CultureInfo.InvariantCulture));
        }

        public static bool Bool(Dictionary<string, object> args, string key)
        {
            object value;
            return args.TryGetValue(key, out value) && value is bool && (bool)value;
        }

        public static List<string> Strings(Dictionary<string, object> args, string key)
        {
            var list = new List<string>();
            object value;
            if (args.TryGetValue(key, out value) && value is IEnumerable && !(value is string))
                foreach (object item in (IEnumerable)value) list.Add(Convert.ToString(item));
            return list;
        }
    }

    internal static class Windows
    {
        private static readonly Dictionary<IntPtr, int> ids = new Dictionary<IntPtr, int>();
        private static readonly Dictionary<int, IntPtr> handles = new Dictionary<int, IntPtr>();
        private static int nextId = 1;
        private static readonly int ownIntegrity = Integrity((uint)Process.GetCurrentProcess().Id);

        /// <summary>Processes whose windows are Bloub itself. They are never listed and never a target.</summary>
        public static readonly HashSet<uint> Own = new HashSet<uint>();

        public static int IdOf(IntPtr handle)
        {
            int id;
            if (ids.TryGetValue(handle, out id)) return id;
            id = nextId++;
            ids[handle] = id;
            handles[id] = handle;
            return id;
        }

        public static IntPtr HandleOf(int id)
        {
            IntPtr handle;
            if (!handles.TryGetValue(id, out handle) || !Native.IsWindow(handle))
                throw new HostError("gone", "That window is no longer open.");
            return handle;
        }

        public static IntPtr Root(IntPtr handle)
        {
            IntPtr root = Native.GetAncestor(handle, 2); // GA_ROOT
            return root == IntPtr.Zero ? handle : root;
        }

        public static uint PidOf(IntPtr handle)
        {
            uint pid;
            Native.GetWindowThreadProcessId(handle, out pid);
            return pid;
        }

        public static bool IsDesktop(string cls) { return cls == "Progman" || cls == "WorkerW"; }

        public static bool IsOwn(IntPtr handle) { return Own.Contains(PidOf(handle)); }

        public static string ClassOf(IntPtr handle)
        {
            var text = new StringBuilder(256);
            Native.GetClassName(handle, text, text.Capacity);
            return text.ToString();
        }

        private static string TitleOf(IntPtr handle)
        {
            var text = new StringBuilder(512);
            Native.GetWindowText(handle, text, text.Capacity);
            return text.ToString().Trim();
        }

        private static string ProcessName(uint pid)
        {
            IntPtr process = Native.OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
            if (process == IntPtr.Zero) return "";
            try
            {
                var name = new StringBuilder(1024);
                uint size = (uint)name.Capacity;
                return Native.QueryFullProcessImageName(process, 0, name, ref size) ? Path.GetFileName(name.ToString()) : "";
            }
            finally { Native.CloseHandle(process); }
        }

        /// <summary>Integrity level of a process, -1 when Windows does not say.</summary>
        private static int Integrity(uint pid)
        {
            IntPtr process = Native.OpenProcess(0x1000, false, pid);
            if (process == IntPtr.Zero) return -1;
            IntPtr token = IntPtr.Zero;
            IntPtr info = IntPtr.Zero;
            try
            {
                if (!Native.OpenProcessToken(process, 0x0008, out token)) return -1; // TOKEN_QUERY
                int needed;
                Native.GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed); // TokenIntegrityLevel
                if (needed <= 0) return -1;
                info = Marshal.AllocHGlobal(needed);
                if (!Native.GetTokenInformation(token, 25, info, needed, out needed)) return -1;
                IntPtr sid = Marshal.ReadIntPtr(info);
                int count = Marshal.ReadByte(Native.GetSidSubAuthorityCount(sid));
                return Marshal.ReadInt32(Native.GetSidSubAuthority(sid, (uint)(count - 1)));
            }
            finally
            {
                if (info != IntPtr.Zero) Marshal.FreeHGlobal(info);
                if (token != IntPtr.Zero) Native.CloseHandle(token);
                Native.CloseHandle(process);
            }
        }

        /// <summary>Windows drops input for programs with more rights than Bloub, without an error.</summary>
        private static bool IsElevated(uint pid)
        {
            int level = Integrity(pid);
            // An administrator's token can not be read from below, so "unknown" counts as well.
            return level == -1 ? ownIntegrity < 0x3000 : level > ownIntegrity;
        }

        private static Native.RECT RectOf(IntPtr handle)
        {
            Native.RECT rect;
            // The frame people see. GetWindowRect adds an invisible border for resizing.
            if (Native.DwmGetWindowAttribute(handle, 9, out rect, Marshal.SizeOf(typeof(Native.RECT))) == 0 && rect.Right > rect.Left) return rect;
            Native.GetWindowRect(handle, out rect);
            return rect;
        }

        public static WindowInfo Describe(IntPtr handle)
        {
            var info = new WindowInfo();
            info.Handle = handle;
            info.Id = IdOf(handle);
            info.Title = TitleOf(handle);
            info.ClassName = ClassOf(handle);
            info.Pid = PidOf(handle);
            info.Process = ProcessName(info.Pid);
            // Store apps live in a frame that belongs to another process.
            if (info.Process.Equals("ApplicationFrameHost.exe", StringComparison.OrdinalIgnoreCase))
            {
                foreach (IntPtr child in Children(handle))
                {
                    uint pid = PidOf(child);
                    if (pid == info.Pid) continue;
                    info.Pid = pid;
                    info.Process = ProcessName(pid);
                    break;
                }
            }
            info.Minimized = Native.IsIconic(handle);
            info.Maximized = Native.IsZoomed(handle);
            info.Elevated = IsElevated(info.Pid);
            info.Hung = Native.IsHungAppWindow(handle);
            info.Rect = RectOf(handle);
            return info;
        }

        [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, Native.EnumProc proc, IntPtr lParam);

        private static List<IntPtr> Children(IntPtr handle)
        {
            var list = new List<IntPtr>();
            EnumChildWindows(handle, delegate(IntPtr child, IntPtr l) { list.Add(child); return true; }, IntPtr.Zero);
            return list;
        }

        private static bool IsCloaked(IntPtr handle)
        {
            int cloaked;
            return Native.DwmGetWindowAttribute(handle, 14, out cloaked, 4) == 0 && cloaked != 0;
        }

        /// <summary>Everything that is on screen, front to back, without Bloub's own windows.</summary>
        public static List<IntPtr> OnScreen()
        {
            var list = new List<IntPtr>();
            Native.EnumWindows(delegate(IntPtr handle, IntPtr l)
            {
                if (Native.IsWindowVisible(handle) && !IsCloaked(handle) && !IsOwn(handle)) list.Add(handle);
                return true;
            }, IntPtr.Zero);
            return list;
        }

        /// <summary>What people would call an open window: the ones Alt+Tab shows.</summary>
        public static bool IsAppWindow(IntPtr handle)
        {
            int style = Native.GetWindowLong(handle, -20); // GWL_EXSTYLE
            if ((style & 0x80) != 0) return false; // WS_EX_TOOLWINDOW
            if ((style & 0x08000000) != 0 && (style & 0x40000) == 0) return false; // WS_EX_NOACTIVATE without WS_EX_APPWINDOW
            if (Native.GetWindow(handle, 4) != IntPtr.Zero && (style & 0x40000) == 0) return false; // owned, no WS_EX_APPWINDOW
            string cls = ClassOf(handle);
            if (IsDesktop(cls) || cls == "Shell_TrayWnd") return false;
            return TitleOf(handle).Length > 0;
        }

        /// <summary>The window in front that is not Bloub's.</summary>
        public static IntPtr Active()
        {
            IntPtr front = Native.GetForegroundWindow();
            if (front != IntPtr.Zero && !IsOwn(front) && Native.IsWindowVisible(front)) return Root(front);
            foreach (IntPtr handle in OnScreen())
                if (!Native.IsIconic(handle) && IsAppWindow(handle)) return handle;
            return IntPtr.Zero;
        }

        private static IntPtr Hit(int x, int y)
        {
            var point = new Native.POINT();
            point.X = x;
            point.Y = y;
            IntPtr hit = Native.WindowFromPoint(point);
            return hit == IntPtr.Zero ? hit : Root(hit);
        }

        /// <summary>True when a click there would land on Bloub itself.</summary>
        public static bool IsOwnAt(int x, int y)
        {
            IntPtr hit = Hit(x, y);
            return hit != IntPtr.Zero && IsOwn(hit);
        }

        /// <summary>The topmost window at a point that is not Bloub's.</summary>
        public static IntPtr At(int x, int y)
        {
            IntPtr hit = Hit(x, y);
            if (hit != IntPtr.Zero && !IsOwn(hit)) return hit;
            foreach (IntPtr handle in OnScreen())
            {
                if (Native.IsIconic(handle)) continue;
                int style = Native.GetWindowLong(handle, -20);
                if ((style & 0x20) != 0 && (style & 0x80000) != 0) continue; // clicks fall through it
                Native.RECT r = RectOf(handle);
                if (x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom) return handle;
            }
            return IntPtr.Zero;
        }

        /// <summary>The dialog that has to be answered before a window can be used again.</summary>
        public static IntPtr BlockedBy(IntPtr handle)
        {
            if (Native.IsWindowEnabled(handle)) return IntPtr.Zero;
            IntPtr popup = Native.GetWindow(handle, 6); // GW_ENABLEDPOPUP
            return popup != IntPtr.Zero && popup != handle && Native.IsWindowVisible(popup) ? popup : IntPtr.Zero;
        }

        /// <summary>Menus, open lists and other small windows of the same program that lie on top of a window.</summary>
        public static List<IntPtr> PopupsOf(IntPtr handle)
        {
            var list = new List<IntPtr>();
            uint pid = PidOf(handle);
            IntPtr owner = Native.GetAncestor(handle, 3);
            foreach (IntPtr other in OnScreen())
            {
                if (other == handle) break;
                if (IsAppWindow(other) || (PidOf(other) != pid && Native.GetAncestor(other, 3) != owner)) continue;
                Native.RECT r = RectOf(other);
                if (r.Right - r.Left < 8 || r.Bottom - r.Top < 8) continue;
                int style = Native.GetWindowLong(other, -20);
                if ((style & 0x20) != 0 && (style & 0x80000) != 0) continue; // shadows
                string cls = ClassOf(other);
                if (cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd" || cls == "Progman" || cls == "WorkerW") continue;
                list.Add(other);
            }
            return list;
        }

        public static bool Activate(IntPtr handle)
        {
            bool ok = BringToFront(Root(handle));
            if (ok) StepBehind(Root(handle));
            // Input that comes before the next picture of the screen still goes to the window that was there.
            Native.DwmFlush();
            // A window that is still opening can take the front back.
            return ok && (IsInFront(Root(handle)) || BringToFront(Root(handle)));
        }

        /// <summary>
        /// Bloub's chat can lie over the window that has the keyboard already. It goes behind it,
        /// so the person sees what Bloub does. The bar and Bloub itself are always on top and stay.
        /// </summary>
        private static void StepBehind(IntPtr handle)
        {
            if ((Native.GetWindowLong(handle, -20) & 0x8) != 0) return; // always on top itself
            var above = new List<IntPtr>();
            bool met = false;
            Native.EnumWindows(delegate(IntPtr other, IntPtr l)
            {
                met = other == handle;
                if (!met && IsOwn(other) && Native.IsWindowVisible(other) && (Native.GetWindowLong(other, -20) & 0x8) == 0) above.Add(other);
                return !met;
            }, IntPtr.Zero);
            if (!met) return; // the Start menu is in no such list
            // Neither moved, resized nor activated, and nobody waits for a page that hangs
            foreach (IntPtr own in above) Native.SetWindowPos(own, handle, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010 | 0x4000);
        }

        private static bool BringToFront(IntPtr handle)
        {
            if (Native.IsIconic(handle)) { Native.ShowWindowAsync(handle, 9); Thread.Sleep(200); } // SW_RESTORE
            // A dialog in front of a blocked window is the one that can be used.
            IntPtr popup = Native.GetLastActivePopup(handle);
            IntPtr target = popup != IntPtr.Zero && Native.IsWindowVisible(popup) && !Native.IsWindowEnabled(handle) ? popup : handle;
            for (int attempt = 0; attempt < 3; attempt++)
            {
                if (IsInFront(handle)) return true;
                if (attempt > 0) Input.Nudge(); // whoever sent the last input may change the front window
                Native.BringWindowToTop(target);
                Native.SetForegroundWindow(target);
                for (int i = 0; i < 15 && !IsInFront(handle); i++) Thread.Sleep(20);
            }
            return IsInFront(handle);
        }

        /// <summary>In front, or a dialog of the same program is.</summary>
        public static bool IsInFront(IntPtr handle)
        {
            IntPtr front = Native.GetForegroundWindow();
            if (front == IntPtr.Zero) return false;
            if (Root(front) == handle || Native.GetAncestor(front, 3) == Native.GetAncestor(handle, 3)) return true; // GA_ROOTOWNER
            // A folder has the same program as the desktop, and is not the desktop.
            if (IsDesktop(ClassOf(handle)) && IsAppWindow(front)) return false;
            // An open menu belongs to the window it came from, which keeps the focus.
            return (!IsAppWindow(handle) && PidOf(front) == PidOf(handle)) || (IsStart(front) && IsStart(handle));
        }

        /// <summary>The Start menu hands over to the search with the first letter.</summary>
        private static bool IsStart(IntPtr handle)
        {
            string name = ProcessName(PidOf(handle)).ToLowerInvariant();
            return name == "startmenuexperiencehost.exe" || name == "searchhost.exe" || name == "searchapp.exe" || name == "searchui.exe";
        }

        /// <summary>
        /// False as soon as another window has the keyboard, also a dialog of the same program:
        /// what was meant for the document must not answer it.
        /// </summary>
        public static bool Stayed(IntPtr front)
        {
            IntPtr now = Native.GetForegroundWindow();
            return now == front || (now != IntPtr.Zero && front != IntPtr.Zero && IsStart(now) && IsStart(front));
        }
    }

    /* ----------------------------------------------------------- mouse and keyboard */

    internal static class Input
    {
        private const uint MOVE = 0x0001, WHEEL = 0x0800, HWHEEL = 0x1000, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000;
        private const uint EXTENDED = 0x0001, KEYUP = 0x0002, UNICODE = 0x0004;
        /// <summary>So many pixels the mouse may be pushed without it being meant.</summary>
        private const double BUMP = 12;
        private static readonly HashSet<ushort> held = new HashSet<ushort>();
        private static string heldButton = "";
        private static uint ownInput;
        private static Native.POINT ownPlace;
        /// <summary>Where the last way led to. A button is pressed there, also when the table was bumped since.</summary>
        private static Native.POINT target;
        /// <summary>The person did something since Bloub's last step, and when that was.</summary>
        private static bool person;
        private static uint personInput;
        /// <summary>The same, and nobody was told yet: the step may not go on.</summary>
        private static bool interrupted;
        private static int trembles;
        /// <summary>Something hangs on the mouse, and this is where it came from.</summary>
        private static bool dragging;
        private static Native.POINT dragFrom;
        private static double pushed;
        private static uint pushedAt;
        /// <summary>Keys that were down before the step. Some programs leave one behind, nobody holds it.</summary>
        private static readonly bool[] stuck = new bool[256];
        /// <summary>Set from the reading thread when the person presses Stop.</summary>
        public static volatile bool Cancelled;

        private static readonly Dictionary<string, ushort> Names = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase)
        {
            { "ctrl", 0x11 }, { "control", 0x11 }, { "strg", 0x11 }, { "shift", 0x10 }, { "umschalt", 0x10 }, { "alt", 0x12 }, { "altgr", 0xA5 },
            { "win", 0x5B }, { "windows", 0x5B }, { "meta", 0x5B }, { "super", 0x5B }, { "cmd", 0x5B },
            { "enter", 0x0D }, { "return", 0x0D }, { "esc", 0x1B }, { "escape", 0x1B }, { "tab", 0x09 }, { "space", 0x20 },
            { "backspace", 0x08 }, { "delete", 0x2E }, { "del", 0x2E }, { "entf", 0x2E }, { "insert", 0x2D }, { "ins", 0x2D },
            { "home", 0x24 }, { "pos1", 0x24 }, { "end", 0x23 }, { "ende", 0x23 }, { "pageup", 0x21 }, { "pgup", 0x21 }, { "pagedown", 0x22 }, { "pgdn", 0x22 },
            { "up", 0x26 }, { "down", 0x28 }, { "left", 0x25 }, { "right", 0x27 },
            { "arrowup", 0x26 }, { "arrowdown", 0x28 }, { "arrowleft", 0x25 }, { "arrowright", 0x27 },
            { "capslock", 0x14 }, { "printscreen", 0x2C }, { "apps", 0x5D }, { "menu", 0x5D }, { "contextmenu", 0x5D },
            { "volumeup", 0xAF }, { "volumedown", 0xAE }, { "volumemute", 0xAD }, { "mute", 0xAD },
            { "playpause", 0xB3 }, { "medianext", 0xB0 }, { "mediaprevious", 0xB1 }, { "mediastop", 0xB2 },
            { "browserback", 0xA6 }, { "browserforward", 0xA7 }, { "browserrefresh", 0xA8 }
        };

        private static readonly HashSet<ushort> Extended = new HashSet<ushort>
        {
            0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x2C, 0x5B, 0x5C, 0x5D, 0xA3, 0xA5, 0x90, 0x6F,
            0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB2, 0xB3, 0xA6, 0xA7, 0xA8
        };

        private static uint LastInput()
        {
            var info = new Native.LASTINPUTINFO();
            info.cbSize = (uint)Marshal.SizeOf(typeof(Native.LASTINPUTINFO));
            Native.GetLastInputInfo(ref info);
            return info.dwTime;
        }

        /// <summary>Mouse or keyboard were used after Bloub's last input, which Windows may count a moment later.</summary>
        private static bool Newer(uint last)
        {
            uint after = unchecked(last - ownInput);
            return ownInput != 0 && after > 60 && after < 0x80000000;
        }

        /// <summary>Milliseconds since the person used mouse or keyboard, -1 if not since Bloub's last step.</summary>
        public static int PersonIdle()
        {
            try { LetGo(); } catch (HostError) { } // the next step says it
            uint last = LastInput(), now = unchecked((uint)Environment.TickCount);
            int idle = (int)Math.Min(now - last, int.MaxValue);
            // A key that somebody holds is counted again and again. One that is not was left behind by a program.
            if (idle >= 1000) for (int vk = 1; vk < 0xFF; vk++) stuck[vk] = IsDown(vk);
            if (ownInput == 0)
            {
                ownInput = Math.Max(1, last);
                Native.GetCursorPos(out ownPlace);
                person = true;
                personInput = last;
            }
            if (AnyKeyDown()) return idle;
            if (Newer(last))
            {
                Native.POINT place;
                Native.GetCursorPos(out place);
                double moved = Distance(place, ownPlace.X, ownPlace.Y);
                // Some mice tremble without a hand and never rest. That is a small way at every single look.
                trembles = moved > 0 && moved < BUMP ? trembles + 1 : 0;
                if (trembles < 3) { person = true; personInput = last; }
                ownInput = last;
                ownPlace = place;
            }
            interrupted = false; // whoever asks knows of it now
            return person ? (int)Math.Min(now - personInput, int.MaxValue) : -1;
        }

        /// <summary>Between two inputs of one step.</summary>
        private static bool PersonCame()
        {
            uint last = LastInput();
            Native.POINT place;
            Native.GetCursorPos(out place);
            // A key that is down, or something newer than Bloub's own input that did not move the mouse: a key that was down, or the wheel.
            if (!interrupted && (AnyKeyDown() || (Newer(last) && Distance(place, ownPlace.X, ownPlace.Y) == 0))) Came(last);
            Pushed(place, last);
            return interrupted;
        }

        private static void Came(uint last)
        {
            interrupted = person = true;
            personInput = last;
        }

        /// <summary>The mouse is not where Bloub left it. Without a key and without a move it is only a hand that rests on it.</summary>
        private static void Pushed(Native.POINT place, uint last)
        {
            double moved = Distance(place, ownPlace.X, ownPlace.Y);
            if (ownInput == 0 || moved == 0) return;
            if (unchecked(last - pushedAt) > 1000) pushed = 0;
            pushedAt = last;
            pushed += moved;
            ownPlace = place;
            ownInput = last;
            if (pushed >= BUMP && !interrupted) Came(last);
        }

        private static double Distance(Native.POINT from, double x, double y)
        {
            return Math.Sqrt(Math.Pow(x - from.X, 2) + Math.Pow(y - from.Y, 2));
        }

        /// <summary>A step begins, or the next part of one. What the person did since anybody asked ends it.</summary>
        public static void Begin()
        {
            LetGo();
            if (ownInput == 0)
            {
                ownInput = Math.Max(1, LastInput());
                Native.GetCursorPos(out ownPlace);
                for (int vk = 1; vk < 0xFF; vk++) stuck[vk] = IsDown(vk);
            }
            else if (PersonCame()) throw new HostError("person", "The person used the mouse or the keyboard, so this was not done.");
            person = false;
            pushed = 0;
            trembles = 0;
        }

        /// <summary>Between two parts of a longer step: Stop and the hands of the person come first.</summary>
        private static void MayGoOn(string done)
        {
            if (Cancelled) throw new HostError("stopped", "The person pressed Stop.");
            if (PersonCame()) throw new HostError("person", "The person used the mouse or the keyboard, so Bloub stopped in the middle of this step" + done + ".");
        }

        private static void Send(List<Native.INPUT> inputs)
        {
            if (inputs.Count == 0) return;
            PersonCame(); // remembered, before Bloub's own input hides it
            IntPtr desktop = Native.OpenInputDesktop(0, false, 0x0001);
            if (desktop == IntPtr.Zero)
                throw new HostError("locked", "Windows shows the lock screen or a security prompt. Only the person can go on there.");
            Native.CloseDesktop(desktop);
            uint sent = Native.SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(Native.INPUT)));
            int error = Marshal.GetLastWin32Error();
            uint now = unchecked((uint)Environment.TickCount);
            Thread.Sleep(5);
            // Whichever is later: Windows may take a moment to count the input.
            uint last = LastInput();
            ownInput = unchecked(last - now) < 0x80000000 ? last : now;
            if (ownInput == 0) ownInput = 1;
            Native.POINT place;
            Native.GetCursorPos(out place);
            if (!inputs.Exists(delegate(Native.INPUT input) { return input.type == 0 && (input.u.mi.dwFlags & MOVE) != 0; })) Pushed(place, last);
            ownPlace = place;
            if (sent != inputs.Count)
                throw new HostError("blocked", "Windows did not accept the input (error " + error + ").");
        }

        private static Native.INPUT Mouse(uint flags, int dx, int dy, int data)
        {
            var input = new Native.INPUT();
            input.type = 0;
            input.u.mi.dwFlags = flags;
            input.u.mi.dx = dx;
            input.u.mi.dy = dy;
            input.u.mi.mouseData = unchecked((uint)data);
            return input;
        }

        private static Native.INPUT Key(ushort vk, bool up)
        {
            var input = new Native.INPUT();
            input.type = 1;
            input.u.ki.wVk = vk;
            input.u.ki.wScan = (ushort)Native.MapVirtualKey(vk, 0);
            input.u.ki.dwFlags = (Extended.Contains(vk) ? EXTENDED : 0) | (up ? KEYUP : 0);
            return input;
        }

        private static Native.INPUT Char(char c, bool up)
        {
            var input = new Native.INPUT();
            input.type = 1;
            input.u.ki.wScan = c;
            input.u.ki.dwFlags = UNICODE | (up ? KEYUP : 0);
            return input;
        }

        /// <summary>An input that does nothing. After it Windows lets this process change the front window.</summary>
        public static void Nudge() { Send(new List<Native.INPUT> { Mouse(0, 0, 0, 0) }); }

        private static Native.INPUT MoveInput(double x, double y)
        {
            int left = Native.GetSystemMetrics(76), top = Native.GetSystemMetrics(77);
            int width = Native.GetSystemMetrics(78), height = Native.GetSystemMetrics(79);
            // Absolute positions run from 0 to 65535 across all screens. Half a pixel more hits the middle.
            int ax = (int)Math.Round((x - left + 0.5) * 65536.0 / width);
            int ay = (int)Math.Round((y - top + 0.5) * 65536.0 / height);
            return Mouse(MOVE | ABSOLUTE | VIRTUALDESK, ax, ay, 0);
        }

        /// <summary>Glides there on a curve, so people can follow what Bloub does.</summary>
        public static void Glide(int x, int y, int ms)
        {
            Native.POINT from;
            Native.GetCursorPos(out from);
            double distance = Distance(from, x, y);
            if (ms > 0 && distance > 4)
            {
                double duration = Math.Min(ms, 90 + distance * 0.35);
                // Not on a ruler: the way bends a little to one side.
                double bend = Math.Min(40, distance * 0.08);
                double nx = -(y - from.Y) / distance, ny = (x - from.X) / distance;
                var watch = Stopwatch.StartNew();
                while (watch.ElapsedMilliseconds < duration)
                {
                    MayGoOn("");
                    double t = watch.ElapsedMilliseconds / duration;
                    double e = t < 0.5 ? 4 * t * t * t : 1 - Math.Pow(-2 * t + 2, 3) / 2;
                    double b = Math.Sin(Math.PI * e) * bend;
                    Send(new List<Native.INPUT> { MoveInput(from.X + (x - from.X) * e + nx * b, from.Y + (y - from.Y) * e + ny * b) });
                    Thread.Sleep(3);
                }
            }
            Send(new List<Native.INPUT> { MoveInput(x, y) });
            // Some remote and virtual screens map the position differently. A click has to be exact.
            for (int attempt = 0; attempt < 3; attempt++)
            {
                Native.POINT place;
                Native.GetCursorPos(out place);
                if (Distance(place, x, y) <= 2) { ownPlace = target = place; return; }
                Native.SetCursorPos(x, y);
                Thread.Sleep(8);
            }
            throw new HostError("person", "The mouse is being moved, so Bloub did not click.");
        }

        private static void Button(string button, bool down, out uint flag, out int data)
        {
            data = 0;
            // People can swap the buttons in Windows. SendInput works below that.
            bool swapped = Native.GetSystemMetrics(23) != 0;
            string physical = button == "right" ? (swapped ? "left" : "right") : button == "middle" ? "middle" : (swapped ? "right" : "left");
            flag = physical == "left" ? (down ? 0x0002u : 0x0004u) : physical == "right" ? (down ? 0x0008u : 0x0010u) : (down ? 0x0020u : 0x0040u);
        }

        private static void Press(string button, bool down)
        {
            uint flag;
            int data;
            Button(button, down, out flag, out data);
            if (down) heldButton = button;
            // Move and press in one go, so a hand on the mouse can not come in between.
            var inputs = new List<Native.INPUT>();
            if (down) inputs.Add(MoveInput(target.X, target.Y));
            inputs.Add(Mouse(flag, 0, 0, data));
            Send(inputs);
            if (!down) heldButton = ""; // not earlier: until then it is Bloub that holds it
        }

        public static void Click(int x, int y, string button, int count, List<string> modifiers, int ms)
        {
            Glide(x, y, ms);
            Thread.Sleep(30);
            MayGoOn("");
            Hold(modifiers);
            try
            {
                for (int i = 0; i < count; i++)
                {
                    if (i > 0) Thread.Sleep(60);
                    Press(button, true);
                    Thread.Sleep(30);
                    Press(button, false);
                }
            }
            finally { Release(); }
        }

        public static void Drag(int x1, int y1, int x2, int y2, int ms)
        {
            Glide(x1, y1, ms);
            Thread.Sleep(60);
            MayGoOn("");
            dragFrom = target;
            dragging = true;
            try
            {
                Press("left", true);
                // Programs only notice a drag after the first few pixels.
                Thread.Sleep(120);
                Glide(x1 + Math.Sign(x2 - x1) * 6, y1 + Math.Sign(y2 - y1) * 6, 0);
                Thread.Sleep(60);
                Glide(x2, y2, Math.Max(ms, 350));
                Thread.Sleep(150);
                MayGoOn("");
                dragging = false; // it goes here
            }
            finally { Release(); }
        }

        public static void Wheel(int x, int y, int dx, int dy, int ms)
        {
            Glide(x, y, ms);
            int steps = Math.Max(Math.Abs(dx), Math.Abs(dy));
            for (int i = 0; i < steps; i++)
            {
                MayGoOn("");
                var inputs = new List<Native.INPUT>();
                if (i < Math.Abs(dy)) inputs.Add(Mouse(WHEEL, 0, 0, dy > 0 ? -120 : 120)); // down is negative for Windows
                if (i < Math.Abs(dx)) inputs.Add(Mouse(HWHEEL, 0, 0, dx > 0 ? 120 : -120));
                Send(inputs);
                Thread.Sleep(24);
            }
        }

        private static ushort KeyCode(string name, List<ushort> extra)
        {
            ushort vk;
            if (Names.TryGetValue(name, out vk)) return vk;
            int number;
            if (name.Length > 1 && (name[0] == 'f' || name[0] == 'F') && int.TryParse(name.Substring(1), out number) && number >= 1 && number <= 24)
                return (ushort)(0x6F + number);
            if (name.Length == 1)
            {
                uint pid;
                IntPtr front = Native.GetForegroundWindow();
                IntPtr layout = Native.GetKeyboardLayout(front == IntPtr.Zero ? 0 : Native.GetWindowThreadProcessId(front, out pid));
                short scan = Native.VkKeyScanEx(char.ToLowerInvariant(name[0]), layout);
                if (scan != -1)
                {
                    // "/" is Shift+7 on a German keyboard: the shortcut needs those keys too.
                    if ((scan & 0x100) != 0) extra.Add(0x10);
                    if ((scan & 0x200) != 0) extra.Add(0x11);
                    if ((scan & 0x400) != 0) extra.Add(0x12);
                    return (ushort)(scan & 0xFF);
                }
                char upper = char.ToUpperInvariant(name[0]);
                if ((upper >= 'A' && upper <= 'Z') || (upper >= '0' && upper <= '9')) return upper;
            }
            throw new HostError("key", "Unknown key \"" + name + "\".");
        }

        private static void Hold(List<string> names)
        {
            foreach (string name in names)
            {
                ushort vk = KeyCode(name, new List<ushort>());
                if (held.Add(vk)) Send(new List<Native.INPUT> { Key(vk, false) });
            }
        }

        /// <summary>`window`: stops as soon as another one has the keyboard. Zero for keys that work everywhere.</summary>
        public static void Keys(List<string> names, int repeat, IntPtr window)
        {
            var codes = new List<ushort>();
            foreach (string name in names)
            {
                var extra = new List<ushort>();
                ushort vk = KeyCode(name, extra);
                foreach (ushort more in extra) if (!codes.Contains(more)) codes.Add(more);
                if (!codes.Contains(vk)) codes.Add(vk);
            }
            IntPtr front = Native.GetForegroundWindow();
            for (int i = 0; i < repeat; i++)
            {
                string done = i == 0 ? "" : " after " + i + " of " + repeat + " presses";
                MayGoOn(done);
                if (window != IntPtr.Zero && !Windows.Stayed(front))
                    throw new HostError("front", "Another window came to the front, so Bloub stopped" + done + ". Look again.");
                try
                {
                    // All at once, so nothing the person types ends up in the middle of a shortcut.
                    var inputs = new List<Native.INPUT>();
                    foreach (ushort vk in codes) { held.Add(vk); inputs.Add(Key(vk, false)); }
                    Send(inputs);
                    Thread.Sleep(30);
                }
                finally { Release(); }
                Thread.Sleep(20);
            }
        }

        /// <summary>Lets go of everything that is still pressed, the last key first. What Windows does not accept stays on the list.</summary>
        public static void Release()
        {
            try
            {
                if (heldButton.Length > 0 && dragging)
                {
                    // Letting go here would drop it wherever the mouse is. Back where it came from nothing happens.
                    Send(new List<Native.INPUT> { MoveInput(dragFrom.X, dragFrom.Y) });
                    Thread.Sleep(60);
                    uint flag;
                    int data;
                    Button(heldButton, false, out flag, out data);
                    Send(new List<Native.INPUT> { MoveInput(dragFrom.X, dragFrom.Y), Mouse(flag, 0, 0, data) });
                    heldButton = "";
                }
                else if (heldButton.Length > 0) Press(heldButton, false);
                dragging = false;
            }
            finally
            {
                if (held.Count > 0)
                {
                    var keys = new List<ushort>(held);
                    keys.Sort(delegate(ushort a, ushort b) { return IsModifier(a).CompareTo(IsModifier(b)); });
                    var inputs = new List<Native.INPUT>();
                    foreach (ushort vk in keys) inputs.Add(Key(vk, true));
                    Send(inputs);
                    held.Clear();
                }
            }
        }

        /// <summary>What could not be let go in its time, because the screen was locked then.</summary>
        private static void LetGo()
        {
            if (heldButton.Length == 0 && held.Count == 0) return;
            uint flag;
            int data;
            if (heldButton.Length > 0)
            {
                Button(heldButton, true, out flag, out data);
                if (!IsDown(flag == 0x0002 ? 1 : flag == 0x0008 ? 2 : 4)) { heldButton = ""; dragging = false; }
            }
            held.RemoveWhere(delegate(ushort vk) { return !IsDown(vk); });
            Release();
        }

        /// <summary>After a helper that ended in the middle of a step: whatever it still holds is let go.</summary>
        public static void ReleaseAll()
        {
            var inputs = new List<Native.INPUT>();
            foreach (ushort vk in new ushort[] { 0x11, 0x10, 0x12, 0x5B }) if (IsDown(vk)) inputs.Add(Key(vk, true));
            // A right button that goes up without having been down opens a menu.
            if (IsDown(0x01)) inputs.Add(Mouse(0x0004, 0, 0, 0));
            if (IsDown(0x02)) inputs.Add(Mouse(0x0010, 0, 0, 0));
            if (IsDown(0x04)) inputs.Add(Mouse(0x0040, 0, 0, 0));
            Send(inputs);
        }

        /// <summary>Any key or button that Bloub does not hold itself. Typed text (0xE7) is Bloub's.</summary>
        private static bool AnyKeyDown()
        {
            for (int vk = 1; vk < 0xFF; vk++)
            {
                if (!IsDown(vk)) { stuck[vk] = false; continue; }
                if (vk == 0xE7 || stuck[vk]) continue;
                if (heldButton.Length > 0 && (vk == 1 || vk == 2 || vk == 4)) continue;
                // Windows has a left and a right one for each of these.
                bool modifier = (vk >= 0x10 && vk <= 0x12) || (vk >= 0xA0 && vk <= 0xA5) || vk == 0x5B || vk == 0x5C;
                if (held.Count > 0 && (modifier || held.Contains((ushort)vk))) continue;
                return true;
            }
            return false;
        }

        private static bool IsDown(int vk) { return (Native.GetAsyncKeyState(vk) & 0x8000) != 0; }

        /// <summary>
        /// What tells whether the person does something else right now. Enter answers a question, so
        /// that key has a name. Of all others it only says that there is one.
        /// </summary>
        public static void Hands(Dictionary<string, object> result)
        {
            bool key = false, button = false, enter = false;
            for (int vk = 1; vk < 0xFF; vk++)
            {
                if (vk == 0xE7 || stuck[vk] || !IsDown(vk)) continue;
                if (vk == 0x0D) enter = true;
                else if (vk < 7 && vk != 3) button = true;
                else key = true;
            }
            Native.POINT place;
            Native.GetCursorPos(out place);
            IntPtr front = Native.GetForegroundWindow();
            // `ms` is only about the time since Bloub's last step, this is not.
            result["rest"] = (int)Math.Min(unchecked((uint)Environment.TickCount - personInput), int.MaxValue);
            result["used"] = (long)personInput; // stays the same until they use something again
            result["last"] = (long)LastInput();
            result["x"] = place.X;
            result["y"] = place.Y;
            result["key"] = key;
            result["button"] = button;
            result["enter"] = enter;
            result["window"] = front == IntPtr.Zero ? 0 : Windows.IdOf(Windows.Root(front));
            result["own"] = front != IntPtr.Zero && Windows.IsOwn(front);
        }

        private static bool IsModifier(ushort vk) { return vk == 0x10 || vk == 0x11 || vk == 0x12 || vk == 0x5B || vk == 0xA5; }

        /// <summary>
        /// Types text as it is, whatever the keyboard layout. `soft`: a new line without sending,
        /// for chats where Enter alone sends the message.
        /// </summary>
        public static void Type(string text, bool soft, IntPtr window)
        {
            text = text.Replace("\r\n", "\n").Replace('\r', '\n');
            var inputs = new List<Native.INPUT>();
            int typed = 0, waiting = 0;
            string pressable = "";
            IntPtr front = Native.GetForegroundWindow();
            foreach (char c in text)
            {
                // The Tab went to a button. The next key would press it, and nobody was asked.
                if (pressable.Length > 0 && c != '\t')
                    throw new HostError("field", "Typing stopped at the " + pressable + " after " + typed + " of " + text.Length + " characters, because it is not a text field. Use pc_click or pc_key there.");
                if (waiting == 0)
                {
                    string done = " after " + typed + " of " + text.Length + " characters";
                    MayGoOn(done);
                    if (window != IntPtr.Zero && !Windows.Stayed(front))
                        throw new HostError("front", "Another window came to the front, so typing stopped" + done + ". Look again.");
                }
                typed++;
                if (c == '\n' || c == '\t')
                {
                    Send(inputs); inputs.Clear(); waiting = 0;
                    Thread.Sleep(15);
                    ushort vk = c == '\n' ? (ushort)0x0D : (ushort)0x09;
                    string before = c == '\t' ? Elements.FocusKey() : "";
                    if (c == '\n' && soft) Send(new List<Native.INPUT> { Key(0x10, false), Key(vk, false), Key(vk, true), Key(0x10, true) });
                    else Send(new List<Native.INPUT> { Key(vk, false), Key(vk, true) });
                    Thread.Sleep(15);
                    if (c != '\t') continue;
                    // Browsers say a moment later where the focus went. In a table it may stay the same element.
                    for (int i = 0; i < 6 && Elements.FocusKey() == before; i++) Thread.Sleep(15);
                    bool password;
                    Elements.AfterTab(out password, out pressable);
                    if (password) throw new HostError("password", "Typing stopped at a password field. The person types passwords.");
                    continue;
                }
                inputs.Add(Char(c, false));
                inputs.Add(Char(c, true));
                waiting++;
                // Never split a character that is made of two (emoji), and give the program time to keep up.
                if (waiting >= 8 && !char.IsHighSurrogate(c)) { Send(inputs); inputs.Clear(); waiting = 0; Thread.Sleep(8); }
            }
            Send(inputs);
        }
    }

    /* ---------------------------------------------------------------- UI elements */

    /// <summary>Reads what a window offers through UI Automation, the interface screen readers use.</summary>
    internal static class Elements
    {
        private class Known { public AutomationElement Element; public int Window; }

        private static readonly Dictionary<int, Known> known = new Dictionary<int, Known>();
        private static readonly Dictionary<string, int> byRuntimeId = new Dictionary<string, int>();
        private static int nextId = 1;
        private static CacheRequest cache;
        private static int reads;

        private static readonly HashSet<int> Usable = new HashSet<int>
        {
            ControlType.Button.Id, ControlType.CheckBox.Id, ControlType.ComboBox.Id, ControlType.Edit.Id, ControlType.Hyperlink.Id,
            ControlType.ListItem.Id, ControlType.MenuItem.Id, ControlType.RadioButton.Id, ControlType.Slider.Id, ControlType.Spinner.Id,
            ControlType.SplitButton.Id, ControlType.TabItem.Id, ControlType.TreeItem.Id, ControlType.DataItem.Id, ControlType.HeaderItem.Id
        };

        private static CacheRequest Request()
        {
            if (cache != null) return cache;
            var request = new CacheRequest();
            request.TreeScope = TreeScope.Element;
            request.AutomationElementMode = AutomationElementMode.Full; // clicked later, so the reference has to stay alive
            request.TreeFilter = Automation.ControlViewCondition;
            foreach (AutomationProperty property in new AutomationProperty[]
            {
                AutomationElement.RuntimeIdProperty, AutomationElement.NameProperty, AutomationElement.ControlTypeProperty,
                AutomationElement.BoundingRectangleProperty, AutomationElement.IsOffscreenProperty, AutomationElement.IsEnabledProperty,
                AutomationElement.IsPasswordProperty, AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsKeyboardFocusableProperty,
                AutomationElement.HelpTextProperty, AutomationElement.FrameworkIdProperty, AutomationElement.NativeWindowHandleProperty,
                AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsTextPatternAvailableProperty,
                ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty, TogglePattern.ToggleStateProperty,
                ExpandCollapsePattern.ExpandCollapseStateProperty, SelectionItemPattern.IsSelectedProperty,
                RangeValuePattern.ValueProperty, ScrollPattern.VerticallyScrollableProperty, ScrollPattern.VerticalScrollPercentProperty
            }) request.Add(property);
            cache = request;
            return request;
        }

        private static object Cached(AutomationElement element, AutomationProperty property)
        {
            object value = element.GetCachedPropertyValue(property, true);
            return value == AutomationElement.NotSupported ? null : value;
        }

        private static bool Is(AutomationElement element, AutomationProperty property)
        {
            object value = Cached(element, property);
            return value is bool && (bool)value;
        }

        private static string TypeName(ControlType type)
        {
            return type == null ? "element" : type.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant();
        }

        public const int NAME_MAX = 160;

        public static string Short(string text, int max)
        {
            if (text == null) return "";
            var clean = new StringBuilder();
            bool space = false;
            foreach (char c in text)
            {
                if (char.IsWhiteSpace(c) || char.IsControl(c)) { space = clean.Length > 0; continue; }
                if (space) { clean.Append(' '); space = false; }
                clean.Append(c);
                if (clean.Length >= max) { clean.Append('\u2026'); break; }
            }
            return clean.ToString();
        }

        private static int Remember(AutomationElement element, int window)
        {
            string key = "";
            object runtime = Cached(element, AutomationElement.RuntimeIdProperty);
            if (runtime is int[]) key = window + ":" + string.Join(".", Array.ConvertAll((int[])runtime, delegate(int n) { return n.ToString(); }));
            int id;
            if (key.Length == 0 || !byRuntimeId.TryGetValue(key, out id))
            {
                id = nextId++;
                if (key.Length > 0) byRuntimeId[key] = id;
            }
            var entry = new Known();
            entry.Element = element;
            entry.Window = window;
            known[id] = entry;
            return id;
        }

        private class Walk
        {
            public int Window;
            public System.Windows.Rect Area;
            public int Max;
            public string[] Words;
            public Stopwatch Watch = Stopwatch.StartNew();
            public int Budget;
            public int Visited;
            public int LongTexts;
            public bool InPopup;
            /// <summary>Open menus and lists have their own part. Some programs list them a second time.</summary>
            public HashSet<int> Popups = new HashSet<int>();
            public bool Cut;
            public List<object> Found = new List<object>();
        }

        /// <summary>
        /// Everything in a window that can be used or read. Goes down level by level, so it can
        /// stop when the time is up and skip what is scrolled out of view.
        /// </summary>
        public static Dictionary<string, object> Read(IntPtr handle, int max, int budget, string find)
        {
            // Windows that never answer would hold everything up.
            if (Native.IsHungAppWindow(handle)) throw new HostError("hung", "That program does not respond right now.");
            if (known.Count > 6000) { known.Clear(); byRuntimeId.Clear(); }
            // References to elements keep parts of other programs in memory until they are collected.
            if (++reads % 12 == 0) GC.Collect();
            var walk = new Walk();
            walk.Window = Windows.IdOf(handle);
            walk.Max = max;
            walk.Budget = budget;
            walk.Words = find.ToLowerInvariant().Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
            var popups = new List<object>();
            using (Request().Activate())
            {
                // An open menu first: it lies on top and is what comes next.
                foreach (IntPtr popup in Windows.PopupsOf(handle))
                {
                    if (popups.Count >= 4) break;
                    int before = walk.Found.Count;
                    walk.Popups.Add(popup.ToInt32());
                    walk.Window = Windows.IdOf(popup);
                    walk.InPopup = true;
                    try { VisitWindow(popup, walk); } catch (ElementNotAvailableException) { continue; }
                    if (walk.Found.Count > before) popups.Add(Windows.Describe(popup).ToJson());
                }
                walk.Window = Windows.IdOf(handle);
                walk.InPopup = false;
                VisitWindow(handle, walk);
            }
            var result = new Dictionary<string, object>();
            result["popups"] = popups;
            result["elements"] = walk.Found;
            result["cut"] = walk.Cut;
            result["visited"] = walk.Visited;
            result["ms"] = walk.Watch.ElapsedMilliseconds;
            return result;
        }

        private static void VisitWindow(IntPtr handle, Walk walk)
        {
            AutomationElement root = AutomationElement.FromHandle(handle);
            walk.Area = root.Cached.BoundingRectangle;
            Visit(root, walk, 0, "");
        }

        private static void Visit(AutomationElement parent, Walk walk, int depth, string parentName)
        {
            if (depth > 60) return;
            AutomationElementCollection children;
            try { children = parent.FindAll(TreeScope.Children, Automation.ControlViewCondition); }
            catch (ElementNotAvailableException) { return; }
            catch (COMException) { return; }
            catch (InvalidOperationException) { return; }
            foreach (AutomationElement child in children)
            {
                if (walk.Found.Count >= walk.Max || walk.Watch.ElapsedMilliseconds > walk.Budget) { walk.Cut = true; return; }
                walk.Visited++;
                if (walk.Popups.Contains(child.Cached.NativeWindowHandle)) continue;
                System.Windows.Rect rect = child.Cached.BoundingRectangle;
                bool empty = rect.IsEmpty || rect.Width < 1 || rect.Height < 1;
                bool outside = !empty && !walk.Area.IsEmpty && !rect.IntersectsWith(walk.Area);
                // Scrolled out of view, with everything in it. A search looks there too.
                if (outside && walk.Words.Length == 0) continue;
                string name = Short(child.Cached.Name, NAME_MAX);
                if (!empty) Add(child, rect, name, parentName, outside, walk);
                Visit(child, walk, depth + 1, name.Length > 0 ? name : parentName);
            }
        }

        private static void Add(AutomationElement element, System.Windows.Rect rect, string name, string parentName, bool outside, Walk walk)
        {
            ControlType type = element.Cached.ControlType;
            int typeId = type == null ? 0 : type.Id;
            bool password = element.Cached.IsPassword;
            bool offscreen = outside || element.Cached.IsOffscreen;
            if (offscreen && walk.Words.Length == 0) return;
            bool usable = Usable.Contains(typeId) || Is(element, AutomationElement.IsInvokePatternAvailableProperty) ||
                Cached(element, TogglePattern.ToggleStateProperty) != null || Cached(element, SelectionItemPattern.IsSelectedProperty) != null;
            bool document = typeId == ControlType.Document.Id;
            string value = "";
            if (!password)
            {
                value = Short(Cached(element, ValuePattern.ValueProperty) as string, 300);
                object range = Cached(element, RangeValuePattern.ValueProperty);
                if (value.Length == 0 && range is double && !double.IsNaN((double)range)) value = Math.Round((double)range, 1).ToString(System.Globalization.CultureInfo.InvariantCulture);
                if (value.Length == 0 && typeId == ControlType.ComboBox.Id && element.Cached.NativeWindowHandle != 0)
                    value = Short(ControlText(new IntPtr(element.Cached.NativeWindowHandle)), 300);
                bool writes = document || typeId == ControlType.Edit.Id;
                if (value.Length == 0 && writes && walk.LongTexts < 4 && Is(element, AutomationElement.IsTextPatternAvailableProperty) && element.Cached.FrameworkId != "Chrome")
                {
                    walk.LongTexts++;
                    value = VisibleText(element, 1500) ?? "";
                }
                if (document) usable = usable || element.Cached.IsKeyboardFocusable;
            }
            bool scrollable = Is(element, ScrollPattern.VerticallyScrollableProperty);
            bool readable = typeId == ControlType.Text.Id || typeId == ControlType.Image.Id || typeId == ControlType.Window.Id ||
                typeId == ControlType.StatusBar.Id || typeId == ControlType.ProgressBar.Id || typeId == ControlType.ToolTip.Id;
            if (!usable && !scrollable && !(readable && name.Length > 0)) return;
            // The label inside a button says the same as the button.
            if (!usable && !scrollable && name == parentName) return;
            string help = name.Length == 0 ? Short(element.Cached.HelpText, 80) : "";
            if (walk.Words.Length > 0)
            {
                string all = (name + " " + value + " " + help + " " + TypeName(type)).ToLowerInvariant();
                foreach (string word in walk.Words) if (!all.Contains(word)) return;
            }
            var item = new Dictionary<string, object>();
            item["type"] = TypeName(type);
            item["name"] = name;
            if (value.Length > 0 && value != name) item["value"] = value;
            if (help.Length > 0) item["help"] = help;
            item["rect"] = Json.Rect(rect.X, rect.Y, rect.Width, rect.Height);
            if (walk.InPopup) item["popup"] = true;
            var flags = new List<object>();
            if (!element.Cached.IsEnabled) flags.Add("disabled");
            if (password) flags.Add("password");
            if (offscreen) flags.Add("offscreen");
            if (element.Cached.HasKeyboardFocus) flags.Add("focused");
            object toggle = Cached(element, TogglePattern.ToggleStateProperty);
            if (toggle is ToggleState) flags.Add((ToggleState)toggle == ToggleState.On ? "on" : (ToggleState)toggle == ToggleState.Off ? "off" : "partly on");
            if (Is(element, SelectionItemPattern.IsSelectedProperty)) flags.Add("selected");
            object expand = Cached(element, ExpandCollapsePattern.ExpandCollapseStateProperty);
            if (expand is ExpandCollapseState && (ExpandCollapseState)expand == ExpandCollapseState.Expanded) flags.Add("open");
            if (expand is ExpandCollapseState && (ExpandCollapseState)expand == ExpandCollapseState.Collapsed) flags.Add("closed");
            if (scrollable)
            {
                object percent = Cached(element, ScrollPattern.VerticalScrollPercentProperty);
                flags.Add(percent is double && (double)percent >= 0 ? "scrolled " + Math.Round((double)percent) + "%" : "scrollable");
            }
            item["flags"] = flags;
            if (usable || scrollable) item["id"] = Remember(element, walk.Window);
            walk.Found.Add(item);
        }

        /// <summary>What a classic control shows, for the ones that do not tell UI Automation.</summary>
        private static string ControlText(IntPtr handle)
        {
            var text = new StringBuilder(300);
            IntPtr done;
            // WM_GETTEXT, and not longer than a moment when the program is busy.
            return Native.SendMessageTimeout(handle, 0x000D, new IntPtr(text.Capacity), text, 2, 200, out done) == IntPtr.Zero ? "" : text.ToString();
        }

        /// <summary>The part of a text that is in view, null when it does not say.</summary>
        private static string VisibleText(AutomationElement element, int max)
        {
            try
            {
                var pattern = (TextPattern)element.GetCurrentPattern(TextPattern.Pattern);
                var text = new StringBuilder();
                foreach (System.Windows.Automation.Text.TextPatternRange range in pattern.GetVisibleRanges())
                {
                    text.Append(range.GetText(max - text.Length)).Append('\n');
                    if (text.Length >= max) break;
                }
                if (text.Length <= 1) text.Append(pattern.DocumentRange.GetText(max));
                return Short(text.ToString(), max);
            }
            catch (Exception) { return null; }
        }

        private static Known Get(int id)
        {
            Known entry;
            if (!known.TryGetValue(id, out entry)) throw new HostError("gone", "There is no element " + id + ". Look again and use a number from the newest list.");
            return entry;
        }

        /// <summary>Where an element is right now, and what a step on it would mean.</summary>
        public static Dictionary<string, object> Locate(int id, bool reveal)
        {
            Known entry = Get(id);
            AutomationElement element = entry.Element;
            IntPtr handle = Windows.HandleOf(entry.Window);
            object pattern;
            if (reveal && element.Current.IsOffscreen && element.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern))
            {
                try { ((ScrollItemPattern)pattern).ScrollIntoView(); Thread.Sleep(180); } catch (InvalidOperationException) { }
            }
            Dictionary<string, object> info = Describe(element);
            info["window"] = Windows.Describe(handle).ToJson();
            AddFiles(info, handle, element.Current.Name);
            System.Windows.Rect rect = element.Current.BoundingRectangle;
            if (!rect.IsEmpty && rect.Width >= 1 && rect.Height >= 1)
            {
                double x = rect.X + rect.Width / 2, y = rect.Y + rect.Height / 2;
                // Links can run over two lines, so their middle may be empty.
                System.Windows.Point point;
                try { if (element.TryGetClickablePoint(out point) && rect.Contains(point)) { x = point.X; y = point.Y; } } catch (Exception) { }
                info["x"] = (int)Math.Round(x);
                info["y"] = (int)Math.Round(y);
            }
            return info;
        }

        private static Dictionary<string, object> Describe(AutomationElement element)
        {
            var info = new Dictionary<string, object>();
            AutomationElement.AutomationElementInformation current = element.Current;
            info["type"] = TypeName(current.ControlType);
            info["name"] = Short(current.Name, NAME_MAX);
            info["password"] = current.IsPassword;
            info["enabled"] = current.IsEnabled;
            info["offscreen"] = current.IsOffscreen;
            info["focused"] = current.HasKeyboardFocus;
            // Icons often have their name only in the little text that appears beside the mouse.
            if (current.Name.Length == 0 && current.HelpText.Length > 0) info["help"] = Short(current.HelpText, 80);
            info["editable"] = IsField(element, current.ControlType);
            // Of two files that are shown with the same name only this tells which one is meant.
            object item;
            if (current.ControlType == ControlType.ListItem && element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out item)) info["selected"] = ((SelectionItemPattern)item).Current.IsSelected;
            return info;
        }

        /// <summary>
        /// Something to write into. The files of the Explorer have a value that can be changed too,
        /// their name, but they are no fields.
        /// </summary>
        private static bool IsField(AutomationElement element, ControlType type)
        {
            if (type == ControlType.Edit || type == ControlType.Document) return true;
            object pattern;
            return (type == ControlType.ComboBox || type == ControlType.Custom || type == ControlType.Spinner || type == ControlType.Pane || type == ControlType.Group) &&
                element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) && !((ValuePattern)pattern).Current.IsReadOnly;
        }

        /// <summary>The element at a point, null when the window there does not say.</summary>
        public static Dictionary<string, object> At(int x, int y, IntPtr window)
        {
            try
            {
                AutomationElement element = AutomationElement.FromPoint(new System.Windows.Point(x, y));
                if (element == null || Windows.Own.Contains((uint)element.Current.ProcessId)) return null;
                Dictionary<string, object> info = Describe(element);
                string whole = element.Current.Name;
                // A click on the label of a button is a click on the button, and one on the name of a file is one on the file.
                ControlType type = element.Current.ControlType;
                if (type == ControlType.Text || type == ControlType.Image || (type == ControlType.Edit && !(bool)info["focused"]))
                {
                    AutomationElement parent = TreeWalker.ControlViewWalker.GetParent(element);
                    if (parent != null && Usable.Contains(parent.Current.ControlType.Id) && (type != ControlType.Edit || parent.Current.ControlType == ControlType.ListItem))
                    {
                        string label = (string)info["name"];
                        info = Describe(parent);
                        if (((string)info["name"]).Length == 0) info["name"] = label;
                        else whole = parent.Current.Name;
                    }
                }
                AddFiles(info, window, whole);
                return info;
            }
            catch (Exception) { return null; }
        }

        /// <summary>The element with the focus, with what is in it: that is what Enter would send or run.</summary>
        public static Dictionary<string, object> Focused(IntPtr window)
        {
            try
            {
                AutomationElement element = AutomationElement.FocusedElement;
                if (element == null || Windows.Own.Contains((uint)element.Current.ProcessId)) return null;
                Dictionary<string, object> info = Describe(element);
                if (!(bool)info["password"] && (bool)info["editable"])
                {
                    bool cut;
                    string value = Content(element, out cut);
                    if (value != null) info["value"] = value;
                    if (cut) info["cut"] = true;
                    if (InList(element)) info["inList"] = true;
                    List<object> meant = value == null || value.Length > 400 ? null : Files.At(value);
                    if (meant != null && meant.Count > 0) info["files"] = meant;
                }
                AddFiles(info, window, element.Current.Name);
                return info;
            }
            catch (Exception) { return null; }
        }

        /// <summary>The field to rename a file is right where the file is, inside the list.</summary>
        private static bool InList(AutomationElement element)
        {
            if (element.Current.ControlType != ControlType.Edit) return false;
            AutomationElement parent = TreeWalker.ControlViewWalker.GetParent(element);
            ControlType type = parent == null ? null : parent.Current.ControlType;
            return type == ControlType.ListItem || type == ControlType.TreeItem || type == ControlType.DataItem || type == ControlType.List || type == ControlType.Tree || type == ControlType.DataGrid;
        }

        private const int FIELD_MAX = 8000; // as much as Bloub types at once

        /// <summary>What a field holds from its beginning, null when it does not say. `cut`: there is more.</summary>
        private static string Content(AutomationElement element, out bool cut)
        {
            cut = false;
            object pattern;
            bool document = element.Current.ControlType == ControlType.Document;
            if (!document && element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
            {
                string value = ((ValuePattern)pattern).Current.Value;
                if (!string.IsNullOrEmpty(value)) { cut = value.Length > FIELD_MAX; return Short(value, FIELD_MAX); }
                if (!element.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return value == null ? null : "";
            }
            // In a browser that is the page as a whole.
            if (!element.TryGetCurrentPattern(TextPattern.Pattern, out pattern) || (document && element.Current.FrameworkId == "Chrome")) return null;
            try
            {
                // Not only what is scrolled into view: a question shows it as all there is.
                string text = ((TextPattern)pattern).DocumentRange.GetText(FIELD_MAX + 1);
                cut = text.Length > FIELD_MAX;
                return Short(text, FIELD_MAX);
            }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// For an item of the Explorer or the desktop: the files it can be. Windows hides endings
        /// such as .exe, so "setup" may be a program. `name` is the name as it is, not shortened.
        /// </summary>
        private static void AddFiles(Dictionary<string, object> info, IntPtr window, string name)
        {
            string type = (string)info["type"];
            if (window == IntPtr.Zero || name.Length == 0 || (type != "listitem" && type != "dataitem")) return;
            List<object> files = Files.Of(window, name);
            if (files.Count > 0) info["files"] = files;
        }

        /// <summary>Tells one focused element from the next.</summary>
        public static string FocusKey()
        {
            try
            {
                AutomationElement element = AutomationElement.FocusedElement;
                return element == null ? "" : string.Join(".", Array.ConvertAll(element.GetRuntimeId(), delegate(int n) { return n.ToString(); }));
            }
            catch (Exception) { return ""; }
        }

        /// <summary>Where a Tab led to: a password field, or something the next key would press (its type and name).</summary>
        public static void AfterTab(out bool password, out string pressable)
        {
            password = false;
            pressable = "";
            try
            {
                AutomationElement element = AutomationElement.FocusedElement;
                if (element == null) return;
                password = element.Current.IsPassword;
                ControlType type = element.Current.ControlType;
                if (type == ControlType.Button || type == ControlType.SplitButton || type == ControlType.Hyperlink || type == ControlType.MenuItem ||
                    type == ControlType.CheckBox || type == ControlType.RadioButton || type == ControlType.TabItem)
                    pressable = TypeName(type) + " \"" + Short(element.Current.Name, 80) + "\"";
            }
            catch (Exception) { }
        }

        /// <summary>
        /// Empties the text field that has the focus. Not with Ctrl+A, which selects every
        /// file or record when the focus is not in a text field.
        /// </summary>
        public static void Clear(IntPtr window)
        {
            AutomationElement element = AutomationElement.FocusedElement;
            object pattern = null;
            ControlType type = element == null ? null : element.Current.ControlType;
            bool hasValue = element != null && element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern);
            bool writable = hasValue && !((ValuePattern)pattern).Current.IsReadOnly;
            // The cell of a table. Typing replaces what is in it, and Ctrl+Home would go to the first cell.
            if (writable && (type == ControlType.DataItem || type == ControlType.Custom)) return;
            if (type != ControlType.Edit && type != ControlType.Document && !(writable && (type == ControlType.ComboBox || type == ControlType.Spinner)))
                throw new HostError("field", "No text field has the focus, so there is nothing to clear. Click the field first.");
            // What a web page as a whole has for a value is its address.
            if (hasValue && type != ControlType.Document && ((ValuePattern)pattern).Current.Value.Length == 0) return;
            Input.Keys(new List<string> { "ctrl", "home" }, 1, window);
            Input.Keys(new List<string> { "ctrl", "shift", "end" }, 1, window);
            Input.Keys(new List<string> { "backspace" }, 1, window);
            Thread.Sleep(40);
        }

        /// <summary>Uses an element without the mouse, for the few that have no place on the screen.</summary>
        public static bool Invoke(int id)
        {
            AutomationElement element = Get(id).Element;
            object pattern;
            ThreadStart action = null;
            if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) { var p = (InvokePattern)pattern; action = delegate { p.Invoke(); }; }
            else if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) { var p = (SelectionItemPattern)pattern; action = delegate { p.Select(); }; }
            else if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) { var p = (TogglePattern)pattern; action = delegate { p.Toggle(); }; }
            else if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) { var p = (ExpandCollapsePattern)pattern; action = delegate { p.Expand(); }; }
            if (action == null) return false;
            // Invoke only returns once a dialog it opened is closed again. Nobody waits for that.
            var thread = new Thread(delegate() { try { action(); } catch (Exception) { } });
            thread.IsBackground = true;
            thread.Start();
            thread.Join(1500);
            return true;
        }

        public static bool Focus(int id)
        {
            try { Get(id).Element.SetFocus(); return true; }
            catch (InvalidOperationException) { return false; }
        }
    }

    /* ------------------------------------------------------- the shell of Windows */

    /// <summary>Speaks to the objects of the Explorer, by name, so nothing has to be installed for it.</summary>
    internal static class Shell
    {
        public static object Open() { return Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application")); }

        public static object Call(object target, string name, params object[] args)
        {
            return target.GetType().InvokeMember(name, System.Reflection.BindingFlags.InvokeMethod, null, target, args);
        }

        public static object Read(object target, string name)
        {
            return target.GetType().InvokeMember(name, System.Reflection.BindingFlags.GetProperty, null, target, null);
        }

        /// <summary>These objects want a single-threaded apartment. False when it took too long.</summary>
        public static bool Run(ThreadStart work, int ms)
        {
            var thread = new Thread(delegate() { try { work(); } catch (Exception) { } });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
            return thread.Join(ms);
        }
    }

    /// <summary>These two tell the tabs of an Explorer window apart. Only the first function of each is used.</summary>
    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IServices
    {
        [PreserveSig] int QueryService(ref Guid service, ref Guid kind, [MarshalAs(UnmanagedType.IUnknown)] out object found);
    }

    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IShellBrowser
    {
        [PreserveSig] int GetWindow(out IntPtr window);
    }

    internal static class Files
    {
        private const int MOST = 100; // so many a question can show

        private static bool IsFolder(string cls) { return cls == "CabinetWClass" || cls == "ExploreWClass"; }

        /// <summary>
        /// The files a step in this window is about, as they are on the disk: what is selected, or with
        /// `name` the one that is called so. `count` can be more than the list. `known` is false when
        /// Windows did not say it in time or not clearly, which is not the same as none.
        /// </summary>
        public static void Meant(IntPtr window, string name, Dictionary<string, object> result)
        {
            var items = new List<object>();
            int count = 0;
            bool known = false;
            IntPtr shows = IntPtr.Zero;
            // A menu belongs to the window it was opened in.
            foreach (IntPtr handle in new IntPtr[] { window, Native.GetAncestor(window, 3), Windows.Root(Native.GetForegroundWindow()) })
            {
                string cls = handle == IntPtr.Zero ? "" : Windows.ClassOf(handle);
                if (!Windows.IsDesktop(cls) && !IsFolder(cls)) continue;
                shows = handle;
                break;
            }
            bool done = shows != IntPtr.Zero && Shell.Run(delegate
            {
                object list = ListOf(shows);
                if (list == null) return;
                if (name.Length > 0)
                {
                    // Of two with the same name nobody knows which.
                    known = Named(list, Windows.IsDesktop(Windows.ClassOf(shows)), name, items) && items.Count == 1;
                    count = 1;
                    return;
                }
                object selected = Shell.Call(list, "SelectedItems");
                int many = (int)Shell.Read(selected, "Count");
                for (int i = 0; i < Math.Min(many, MOST); i++) items.Add(Item(Shell.Call(selected, "Item", i)));
                count = many;
                known = true;
            }, 2500);
            // Half a list would look like all of it.
            bool all = done && known;
            result["known"] = all;
            result["items"] = all ? items : new List<object>();
            result["count"] = all ? count : 0;
        }

        private static Dictionary<string, object> Item(object entry)
        {
            string path = Shell.Read(entry, "Path") as string ?? "";
            // What lies in the recycle bin has another name on the disk, and "This PC" is no folder there.
            bool real = path.IndexOf("\\$Recycle.Bin\\", StringComparison.OrdinalIgnoreCase) < 0 && (Directory.Exists(path) || File.Exists(path));
            string name = Shell.Read(entry, "Name") as string ?? "";
            string file = real ? Path.GetFileName(path) : name;
            // In a zip folder and in the recycle bin the ending is hidden too.
            if (!real && path.IndexOf('\\') > 0)
            {
                string ending = Path.GetExtension(path);
                if (!name.EndsWith(ending, StringComparison.OrdinalIgnoreCase)) file = name + ending;
            }
            // A zip file is a folder for the Explorer, but not on the disk.
            bool folder = real ? Directory.Exists(path) : (bool)Shell.Read(entry, "IsFolder");
            return Item(name, folder ? name : file, real ? path : "", folder);
        }

        /// <summary>`name` is what the Explorer shows, `file` with the ending that it may hide.</summary>
        private static Dictionary<string, object> Item(string name, string file, string path, bool folder)
        {
            var item = new Dictionary<string, object>();
            item["name"] = name;
            item["file"] = file;
            item["path"] = path;
            item["folder"] = folder;
            return item;
        }

        /// <summary>The list of files in a window, null when nobody can say which of its tabs is in front.</summary>
        private static object ListOf(IntPtr window)
        {
            object windows = Shell.Call(Shell.Open(), "Windows");
            if (Windows.IsDesktop(Windows.ClassOf(window)))
            {
                var args = new object[] { 0, null, 8, 0, 1 }; // the desktop, as an object
                var changes = new System.Reflection.ParameterModifier(5);
                changes[3] = true;
                object desktop = windows.GetType().InvokeMember("FindWindowSW", System.Reflection.BindingFlags.InvokeMethod, null, windows, args,
                    new System.Reflection.ParameterModifier[] { changes }, null, null);
                return desktop == null ? null : Shell.Read(desktop, "Document");
            }
            // Since Windows 11 a window has tabs. The one in front is the first.
            IntPtr tab = Native.FindWindowEx(window, IntPtr.Zero, "ShellTabWindowClass", null);
            int count = (int)Shell.Read(windows, "Count");
            for (int i = 0; i < count; i++)
            {
                try
                {
                    object item = Shell.Call(windows, "Item", i);
                    if (item == null || Convert.ToInt64(Shell.Read(item, "HWND")) != window.ToInt64()) continue;
                    if (tab == IntPtr.Zero || TabOf(item) == tab) return Shell.Read(item, "Document");
                }
                catch (Exception) { } // one that is closing right now
            }
            return null;
        }

        private static IntPtr TabOf(object item)
        {
            var services = item as IServices;
            if (services == null) return IntPtr.Zero;
            var top = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
            Guid kind = typeof(IShellBrowser).GUID;
            object found;
            IntPtr window = IntPtr.Zero;
            if (services.QueryService(ref top, ref kind, out found) != 0) return IntPtr.Zero;
            var browser = found as IShellBrowser;
            return browser != null && browser.GetWindow(out window) == 0 ? window : IntPtr.Zero;
        }

        /// <summary>
        /// Everything in this list that has the name, also when Windows hides the ending of it. The name
        /// comes shortened, so all are compared like that. False when there are too many to look at.
        /// </summary>
        private static bool Named(object list, bool desktop, string name, List<object> items)
        {
            object folder = Shell.Read(list, "Folder");
            string path = Shell.Read(Shell.Read(folder, "Self"), "Path") as string ?? "";
            if (Directory.Exists(path))
            {
                var folders = new List<string>();
                folders.Add(path);
                if (desktop) folders.Add(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory));
                foreach (string place in folders)
                {
                    foreach (string file in Directory.GetFileSystemEntries(place))
                    {
                        string whole = Path.GetFileName(file);
                        bool same = SameShort(whole, name);
                        if (!same && !SameShort(Path.GetFileNameWithoutExtension(file), name)) continue;
                        bool inner = Directory.Exists(file);
                        if (same || !inner) items.Add(Item(name, whole, file, inner));
                    }
                }
                return true;
            }
            // A search or "Home" shows files from many folders.
            object entries = Shell.Call(folder, "Items");
            int many = (int)Shell.Read(entries, "Count");
            if (many > 300) return false;
            for (int i = 0; i < many; i++)
            {
                object entry = Shell.Call(entries, "Item", i);
                if (entry != null && SameShort(Shell.Read(entry, "Name") as string, name)) items.Add(Item(entry));
            }
            return true;
        }

        private static bool SameShort(string whole, string name) { return Same(Elements.Short(whole, Elements.NAME_MAX), name); }

        /// <summary>The names of the files an item in this window can be, with their endings.</summary>
        public static List<object> Of(IntPtr window, string name)
        {
            var found = new List<object>();
            string cls = Windows.ClassOf(window);
            var folders = new List<string>();
            if (Windows.IsDesktop(cls))
            {
                folders.Add(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
                folders.Add(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory));
            }
            else if (IsFolder(cls)) Shell.Run(delegate { Look(window, name, folders, found); }, 1500);
            lock (found)
            {
                foreach (string folder in folders.ToArray())
                {
                    try
                    {
                        foreach (string file in Directory.GetFiles(folder, name + "*"))
                        {
                            string whole = Path.GetFileName(file);
                            if (found.Count < 8 && (Same(whole, name) || Same(Path.GetFileNameWithoutExtension(file), name))) found.Add(whole);
                        }
                    }
                    catch (Exception) { } // not a folder on a disk, or a name no file can have
                }
                return new List<object>(found);
            }
        }

        /// <summary>The files a typed path can mean. Windows also finds "setup" when there is a "setup.exe".</summary>
        public static List<object> At(string typed)
        {
            var found = new List<object>();
            string path = Environment.ExpandEnvironmentVariables(typed.Trim(' ', '"'));
            if (path.Length < 4 || path[1] != ':' || path[2] != '\\') return found;
            try
            {
                if (Directory.Exists(path)) return found;
                string name = Path.GetFileName(path);
                foreach (string file in Directory.GetFiles(Path.GetDirectoryName(path), name + ".*")) if (found.Count < 8) found.Add(Path.GetFileName(file));
            }
            catch (Exception) { }
            return found;
        }

        private static bool Same(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }

        /// <summary>The folders an Explorer window shows, one for each tab.</summary>
        private static void Look(IntPtr window, string name, List<string> folders, List<object> found)
        {
            object windows = Shell.Call(Shell.Open(), "Windows");
            int count = (int)Shell.Read(windows, "Count");
            for (int i = 0; i < count; i++)
            {
                object folder;
                try
                {
                    object item = Shell.Call(windows, "Item", i);
                    if (item == null || Convert.ToInt64(Shell.Read(item, "HWND")) != window.ToInt64()) continue;
                    folder = Shell.Read(Shell.Read(item, "Document"), "Folder");
                }
                catch (Exception) { continue; }
                string path = Shell.Read(Shell.Read(folder, "Self"), "Path") as string ?? "";
                if (Directory.Exists(path)) { lock (found) folders.Add(path); continue; }
                // A search or "Home" shows files from many folders.
                object items = Shell.Call(folder, "Items");
                int many = Math.Min((int)Shell.Read(items, "Count"), 200);
                for (int n = 0; n < many; n++)
                {
                    object entry = Shell.Call(items, "Item", n);
                    if (entry == null || !Same(Shell.Read(entry, "Name") as string, name)) continue;
                    lock (found) found.Add(Path.GetFileName(Shell.Read(entry, "Path") as string ?? ""));
                }
            }
        }
    }

    /* ----------------------------------------------------------------------- apps */

    internal static class Apps
    {
        private static List<object> list;
        private static readonly HashSet<string> allowed = new HashSet<string>();

        /// <summary>What the Start menu offers, Store apps too.</summary>
        public static List<object> All(bool refresh)
        {
            if (list != null && !refresh) return list;
            var found = new List<object>();
            Shell.Run(delegate
            {
                object folder = Shell.Call(Shell.Open(), "NameSpace", "shell:AppsFolder");
                object items = folder == null ? null : Shell.Call(folder, "Items");
                int count = items == null ? 0 : (int)Shell.Read(items, "Count");
                for (int i = 0; i < count; i++)
                {
                    object item = Shell.Call(items, "Item", i);
                    if (item == null) continue;
                    var app = new Dictionary<string, object>();
                    app["name"] = (string)Shell.Read(item, "Name");
                    app["id"] = (string)Shell.Read(item, "Path");
                    lock (found) found.Add(app);
                }
            }, 8000);
            lock (found) list = new List<object>(found);
            foreach (object app in list) allowed.Add((string)((Dictionary<string, object>)app)["id"]);
            return list;
        }

        public static void Start(string id)
        {
            All(false);
            if (!allowed.Contains(id)) throw new HostError("app", "That app is not in the Start menu.");
            var start = new ProcessStartInfo("explorer.exe", "\"shell:AppsFolder\\" + id + "\"");
            start.UseShellExecute = false;
            Process.Start(start).Dispose();
        }
    }

    /* --------------------------------------------------------------------- server */

    public static class Host
    {
        private static StreamWriter output;
        private static readonly JavaScriptSerializer json = new JavaScriptSerializer();

        public static void Run()
        {
            json.MaxJsonLength = int.MaxValue;
            var utf8 = new UTF8Encoding(false);
            var input = new StreamReader(Console.OpenStandardInput(), utf8);
            output = new StreamWriter(Console.OpenStandardOutput(), utf8);
            output.NewLine = "\n";
            output.AutoFlush = true;
            // Real pixels everywhere, on every screen.
            try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
            // UI Automation wants a thread that is not a window thread.
            var worker = new Thread(Work);
            worker.SetApartmentState(ApartmentState.MTA);
            worker.IsBackground = true;
            worker.Start();
            string line;
            // The pipe closes when Bloub ends, so nothing is left behind.
            while ((line = input.ReadLine()) != null)
            {
                if (line.Trim().Length == 0) continue;
                // Stop does not wait in the queue: it breaks off what runs right now.
                if (line.Contains("\"op\":\"stop\"")) Input.Cancelled = true;
                requests.Add(line);
            }
            Input.Cancelled = true;
            requests.CompleteAdding();
            worker.Join(2000);
            try { Input.Release(); } catch (HostError) { }
        }

        /// <summary>Without real pixels every click would land next to its place.</summary>
        private static bool realPixels = true;

        private static readonly BlockingCollection<string> requests = new BlockingCollection<string>();

        private static void Work()
        {
            try
            {
                if (Native.SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero && Native.SetThreadDpiAwarenessContext(new IntPtr(-3)) == IntPtr.Zero)
                    realPixels = false;
            }
            catch (EntryPointNotFoundException) { }
            var hello = new Dictionary<string, object>();
            hello["ready"] = true;
            Write(hello);
            foreach (string line in requests.GetConsumingEnumerable())
            {
                var reply = new Dictionary<string, object>();
                try
                {
                    var request = json.Deserialize<Dictionary<string, object>>(line);
                    reply["id"] = request.ContainsKey("id") ? request["id"] : null;
                    reply["result"] = Handle(Json.Text(request, "op"), request);
                }
                catch (HostError error) { reply["code"] = error.Code; reply["error"] = error.Message; }
                catch (ElementNotAvailableException) { reply["code"] = "gone"; reply["error"] = "That element is no longer there. Look again."; }
                catch (Exception error) { reply["code"] = "error"; reply["error"] = error.GetType().Name + ": " + error.Message; }
                Write(reply);
            }
        }

        private static void Write(Dictionary<string, object> message)
        {
            output.WriteLine(json.Serialize(message));
        }

        private static object Handle(string op, Dictionary<string, object> args)
        {
            var result = new Dictionary<string, object>();
            int x = Json.Int(args, "x", 0), y = Json.Int(args, "y", 0), ms = Json.Int(args, "ms", 0);
            switch (op)
            {
                case "own":
                    Windows.Own.Clear();
                    foreach (string pid in Json.Strings(args, "pids")) Windows.Own.Add(uint.Parse(pid));
                    Windows.Own.Add((uint)Process.GetCurrentProcess().Id);
                    return result;

                case "windows":
                {
                    var list = new List<object>();
                    foreach (IntPtr handle in Windows.OnScreen())
                        if (Windows.IsAppWindow(handle)) list.Add(Windows.Describe(handle).ToJson());
                    // Also what no list shows, so a window that is new since then can be told apart.
                    var all = new List<object>();
                    foreach (IntPtr handle in Windows.OnScreen()) all.Add(Windows.IdOf(handle));
                    IntPtr active = Windows.Active();
                    result["windows"] = list;
                    result["all"] = all;
                    result["active"] = active == IntPtr.Zero ? null : Windows.Describe(active).ToJson();
                    Native.POINT mouse;
                    Native.GetCursorPos(out mouse);
                    result["mouse"] = Json.Rect(mouse.X, mouse.Y, 0, 0);
                    return result;
                }

                case "read":
                {
                    IntPtr handle = Windows.HandleOf(Json.Int(args, "window", 0));
                    return Elements.Read(handle, Json.Int(args, "max", 250), Json.Int(args, "budget", 2500), Json.Text(args, "find"));
                }

                case "locate":
                    return Elements.Locate(Json.Int(args, "element", 0), Json.Bool(args, "reveal"));

                case "at":
                {
                    IntPtr handle = Windows.At(x, y);
                    result["own"] = Windows.IsOwnAt(x, y);
                    result["window"] = handle == IntPtr.Zero ? null : Windows.Describe(handle).ToJson();
                    result["element"] = handle == IntPtr.Zero ? null : Elements.At(x, y, handle);
                    return result;
                }

                case "focused":
                {
                    IntPtr front = Native.GetForegroundWindow();
                    result["window"] = front == IntPtr.Zero ? null : Windows.Describe(Windows.Root(front)).ToJson();
                    result["own"] = front != IntPtr.Zero && Windows.IsOwn(front);
                    result["element"] = Elements.Focused(front == IntPtr.Zero ? front : Windows.Root(front));
                    return result;
                }

                case "idle":
                    result["ms"] = Input.PersonIdle();
                    Input.Hands(result);
                    return result;

                case "hands":
                    Input.Hands(result);
                    return result;

                case "files":
                    Files.Meant(Windows.HandleOf(Json.Int(args, "window", 0)), Json.Text(args, "name"), result);
                    return result;

                case "activate":
                {
                    result["ok"] = Windows.Activate(Windows.HandleOf(Json.Int(args, "window", 0)));
                    // For a menu that is the window it came from.
                    IntPtr front = Native.GetForegroundWindow();
                    result["window"] = front == IntPtr.Zero ? 0 : Windows.IdOf(Windows.Root(front));
                    return result;
                }

                case "arrange":
                    Arrange(Windows.HandleOf(Json.Int(args, "window", 0)), Json.Text(args, "action"), args);
                    return result;

                case "click":
                    Input.Begin();
                    ExpectWindow(args, x, y);
                    Input.Click(x, y, Json.Text(args, "button"), Json.Int(args, "count", 1), Json.Strings(args, "hold"), ms);
                    return result;

                case "move":
                    Input.Begin();
                    Input.Glide(x, y, ms);
                    return result;

                case "drag":
                    Input.Begin();
                    ExpectWindow(args, x, y);
                    Input.Drag(x, y, Json.Int(args, "toX", 0), Json.Int(args, "toY", 0), ms);
                    return result;

                case "wheel":
                    Input.Begin();
                    ExpectWindow(args, x, y);
                    Input.Wheel(x, y, Json.Int(args, "dx", 0), Json.Int(args, "dy", 0), ms);
                    return result;

                case "type":
                    Input.Begin();
                    ExpectFront(args);
                    Input.Type(Json.Text(args, "text"), Json.Bool(args, "soft"), Expected(args));
                    return result;

                case "clear":
                    Input.Begin();
                    ExpectFront(args);
                    Elements.Clear(Expected(args));
                    return result;

                case "keys":
                    Input.Begin();
                    ExpectFront(args);
                    Input.Keys(Json.Strings(args, "keys"), Json.Int(args, "repeat", 1), Expected(args));
                    return result;

                case "invoke":
                    result["ok"] = Elements.Invoke(Json.Int(args, "element", 0));
                    return result;

                case "focus":
                    result["ok"] = Elements.Focus(Json.Int(args, "element", 0));
                    return result;

                case "stop":
                    try
                    {
                        Input.Release();
                        if (Json.Bool(args, "all")) Input.ReleaseAll();
                    }
                    finally { Input.Cancelled = false; }
                    return result;

                case "apps":
                    result["apps"] = Apps.All(Json.Bool(args, "refresh"));
                    return result;

                case "start":
                    Apps.Start(Json.Text(args, "app"));
                    return result;
            }
            throw new HostError("op", "Unknown request " + op + ".");
        }

        private static IntPtr Expected(Dictionary<string, object> args)
        {
            int id = Json.Int(args, "window", 0);
            return id == 0 ? IntPtr.Zero : Windows.HandleOf(id);
        }

        /// <summary>Between the check and the click another window can slide in. Then nothing is clicked.</summary>
        private static void ExpectWindow(Dictionary<string, object> args, int x, int y)
        {
            if (!realPixels) throw new HostError("pixels", "This version of Windows does not say where things really are on the screen, so Bloub can not click.");
            if (Windows.IsOwnAt(x, y)) throw new HostError("own", "Bloub's own window is in the way.");
            IntPtr wanted = Expected(args);
            if (wanted == IntPtr.Zero) return;
            IntPtr dialog = Windows.BlockedBy(wanted);
            if (dialog != IntPtr.Zero)
                throw new HostError("covered", "That window waits for its dialog \"" + Elements.Short(Windows.Describe(dialog).Title, 80) + "\". Answer the dialog first.");
            IntPtr there = Windows.At(x, y);
            if (there == wanted || (there != IntPtr.Zero && Native.GetAncestor(there, 3) == Native.GetAncestor(wanted, 3))) return;
            string title = there == IntPtr.Zero ? "nothing" : "\"" + Elements.Short(Windows.Describe(there).Title, 80) + "\"";
            throw new HostError("covered", "Another window (" + title + ") is in front at that place now. Look again.");
        }

        private static void ExpectFront(Dictionary<string, object> args)
        {
            IntPtr wanted = Expected(args);
            if (wanted != IntPtr.Zero && !Windows.IsInFront(wanted))
                throw new HostError("front", "Another window came to the front, so nothing was typed. Look again.");
        }

        private static void Arrange(IntPtr handle, string action, Dictionary<string, object> args)
        {
            switch (action)
            {
                case "minimize": Native.ShowWindowAsync(handle, 6); break;
                case "maximize": Native.ShowWindowAsync(handle, 3); break;
                case "restore": Native.ShowWindowAsync(handle, 9); break;
                case "close": Native.PostMessage(handle, 0x0010, IntPtr.Zero, IntPtr.Zero); break; // WM_CLOSE: the program may still ask
                case "place":
                {
                    if (Native.IsZoomed(handle) || Native.IsIconic(handle)) { Native.ShowWindowAsync(handle, 9); Thread.Sleep(250); }
                    // The invisible border around a window is not part of the place it should take.
                    Native.RECT outer, seen;
                    Native.GetWindowRect(handle, out outer);
                    if (Native.DwmGetWindowAttribute(handle, 9, out seen, Marshal.SizeOf(typeof(Native.RECT))) != 0) seen = outer;
                    int left = Json.Int(args, "x", 0) - (seen.Left - outer.Left), top = Json.Int(args, "y", 0) - (seen.Top - outer.Top);
                    int width = Json.Int(args, "width", 800) + (seen.Left - outer.Left) + (outer.Right - seen.Right);
                    int height = Json.Int(args, "height", 600) + (seen.Top - outer.Top) + (outer.Bottom - seen.Bottom);
                    Native.SetWindowPos(handle, IntPtr.Zero, left, top, width, height, 0x0004 | 0x0010 | 0x4000); // no z-order, no focus, async
                    break;
                }
                default: throw new HostError("op", "Unknown window action " + action + ".");
            }
            Thread.Sleep(150);
        }
    }
}
