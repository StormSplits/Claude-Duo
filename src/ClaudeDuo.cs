// Claude Duo: opens a second Claude desktop app with its own login that shares the main
// Claude folder, keeps the helper running, and gives that app its own icon and taskbar button.
using System;
using System.Collections;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Claude Duo")]
[assembly: AssemblyProduct("Claude Duo")]
[assembly: AssemblyVersion("2.0.0.0")]

static class ClaudeDuo {
    const string AppId = "ClaudeDuo.Desktop";
    static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    static readonly string Shared = Path.Combine(Home, ".claude"); // chats, logs and settings of both apps
    static readonly string OldFolder = Path.Combine(Home, ".claude-work"); // version 1 kept copies here
    // This name stays as first created, so an existing sign-in is kept.
    static readonly string Profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Claude-Work");
    static readonly string State = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ClaudeDuo");

    [STAThread]
    static int Main() {
        try { return Run(); }
        catch (Exception e) { Log(e.ToString()); MessageBox.Show(e.Message, "Claude Duo", MessageBoxButtons.OK, MessageBoxIcon.Error); return 1; }
    }

    static int Run() {
        Directory.CreateDirectory(State);
        // Settings inherited from another Claude session must not leak in
        foreach (DictionaryEntry v in Environment.GetEnvironmentVariables()) {
            string n = ((string)v.Key).ToUpperInvariant();
            if (n.StartsWith("CLAUDE") || n.StartsWith("ANTHROPIC")) Environment.SetEnvironmentVariable((string)v.Key, null);
        }
        using (var mutex = new Mutex(false, "Local\\ClaudeDuo")) {
            Directory.CreateDirectory(Path.Combine(Shared, "projects")); Directory.CreateDirectory(Profile);
            bool mine = false;
            if (NeedsMerge()) {
                const string ask = "Claude Duo now keeps all chats in one folder, shared by both apps.\n\nTo move your chats over, quit the second Claude app from its tray icon, wait a minute, then open Claude Duo again.";
                if (FindClaude() != null || !(mine = Take(mutex, 45000))) { MessageBox.Show(ask, "Claude Duo", MessageBoxButtons.OK, MessageBoxIcon.Information); return 0; }
            }
            try {
                if (mine && NeedsMerge()) Merge();
                OpenClaude(); // when already open, this brings its window forward
                // Another Claude Duo is normally in charge. The short wait covers one that is just closing.
                if (!mine) mine = Take(mutex, 5000);
                if (mine) Supervise();
            } finally { if (mine) mutex.ReleaseMutex(); }
        }
        return 0;
    }

    static bool Take(Mutex m, int ms) { try { return m.WaitOne(ms); } catch (AbandonedMutexException) { return true; } }

    static bool NeedsMerge() { return Directory.Exists(OldFolder) && File.Exists(Path.Combine(State, "state.json")); }
    static void Merge() {
        string backup = Path.Combine(Home, ".claude-duo-backup", DateTime.Now.ToString("yyyy-MM-dd-HHmmss"));
        using (var p = Helper("--merge \"" + OldFolder + "\" \"" + backup + "\"")) {
            p.WaitForExit();
            if (p.ExitCode != 0) throw new Exception("Your chats could not be moved to the shared folder yet, so the second app was not opened. Nothing was deleted.\n\nClose Claude, then try again. Details: " + Path.Combine(State, "helper.log"));
        }
    }

    static Process Hidden(string exe, string args) {
        return Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true });
    }

    static void OpenClaude() {
        var ask = new ProcessStartInfo("powershell.exe", "-NoProfile -Command \"(Get-AppxPackage -Name Claude | Sort-Object {[version]$_.Version} | Select-Object -Last 1).InstallLocation\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
        string dir; using (var p = Process.Start(ask)) { dir = p.StandardOutput.ReadToEnd().Trim(); p.WaitForExit(); }
        string exe = Path.Combine(dir, "app\\Claude.exe");
        if (dir == "" || !File.Exists(exe)) throw new Exception("The Claude desktop app was not found. Install or update it, then try again.");
        var start = new ProcessStartInfo(exe, "--user-data-dir=\"" + Profile + "\"") { UseShellExecute = false };
        Process.Start(start);
    }

    static Process Helper(string args) {
        string script = Path.Combine(State, "helper.mjs");
        using (Stream r = Assembly.GetExecutingAssembly().GetManifestResourceStream("helper.mjs")) using (var f = File.Create(script)) r.CopyTo(f);
        string node = "node.exe";
        string std = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs\\node.exe");
        if (File.Exists(std)) node = std;
        return Hidden(node, "\"" + script + "\" \"" + Shared + "\" \"" + State + "\" " + args);
    }

    // Returns an open process handle, so Windows cannot give the same id to another program meanwhile.
    static Process FindClaude() {
        try {
            using (var q = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='claude.exe'"))
                foreach (ManagementObject o in q.Get()) {
                    string c = o["CommandLine"] as string;
                    if (c == null || c.IndexOf("--type=") >= 0 || c.IndexOf("--user-data-dir", StringComparison.OrdinalIgnoreCase) < 0 || c.IndexOf(Profile, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    var p = Process.GetProcessById(Convert.ToInt32(o["ProcessId"]));
                    if (!p.HasExited) return p;
                }
        } catch (Exception e) { LogOnce("find: ", e); } // closed while we looked, or Windows was busy: try again
        return null;
    }

    static void Supervise() {
        Process claude = null, helper = null;
        DateTime helperNext = DateTime.MinValue, lastSeen = DateTime.Now;
        IntPtr big = LoadOwnIcon(256), small = LoadOwnIcon(32);
        while (true) {
            if (claude == null || claude.HasExited) claude = FindClaude();
            if (claude != null) lastSeen = DateTime.Now;
            else if (DateTime.Now - lastSeen > TimeSpan.FromSeconds(30)) return; // closed for good; the helper follows

            if (helper != null && helper.HasExited) {
                bool busy = helper.ExitCode == 3; // another helper is already doing the work
                if (!busy) Log("helper stopped, code " + helper.ExitCode);
                helperNext = DateTime.Now.AddSeconds(busy ? 60 : 15);
                helper = null;
            }
            if (helper == null && DateTime.Now >= helperNext) {
                helperNext = DateTime.Now.AddSeconds(15);
                try { helper = Helper("--parent " + Process.GetCurrentProcess().Id); }
                catch (Exception e) {
                    if (LogOnce("helper: ", e)) ThreadPool.QueueUserWorkItem(delegate { MessageBox.Show("Claude is open, but new chats may not show in both apps: " + e.Message, "Claude Duo"); });
                }
            }
            if (claude != null) try { Brand(claude.Id, big, small); BrandTray(claude.Id, small); } catch (Exception e) { LogOnce("icon: ", e); }
            Thread.Sleep(1000);
        }
    }

    static readonly System.Collections.Generic.HashSet<string> logged = new System.Collections.Generic.HashSet<string>();
    static bool LogOnce(string what, Exception e) { if (!logged.Add(what + e.GetType())) return false; Log(what + e); return true; }
    static void Log(string m) { try { File.AppendAllText(Path.Combine(State, "launcher.log"), DateTime.Now.ToString("s") + " " + m + "\r\n"); } catch { } }

    // ---- icon and taskbar identity ----
    static IntPtr LoadOwnIcon(int size) {
        var h = new IntPtr[1]; var id = new uint[1];
        PrivateExtractIcons(Application.ExecutablePath, 0, size, size, h, id, 1, 0);
        return h[0];
    }

    static void Brand(int pid, IntPtr big, IntPtr small) {
        EnumWindows(delegate (IntPtr w, IntPtr _) {
            uint owner; GetWindowThreadProcessId(w, out owner);
            if (owner != pid || !IsWindowVisible(w) || GetWindow(w, 4) != IntPtr.Zero || GetWindowTextLength(w) == 0) return true;
            SetIcon(w, 1, big); SetIcon(w, 0, small);
            SetIdentity(w);
            return true;
        }, IntPtr.Zero);
    }

    // The app draws its own tray icon and redraws it on theme or status changes, so ours is reapplied.
    static IntPtr trayWindow; static uint trayId; static DateTime trayAt;
    static void BrandTray(int pid, IntPtr icon) {
        IntPtr host = IntPtr.Zero;
        EnumWindows(delegate (IntPtr w, IntPtr _) {
            uint owner; GetWindowThreadProcessId(w, out owner);
            if (owner != pid) return true;
            var name = new StringBuilder(64); GetClassName(w, name, 64);
            if (name.ToString() != "Electron_NotifyIconHostWindow") return true;
            host = w; return false;
        }, IntPtr.Zero);
        if (host == IntPtr.Zero) return;
        for (uint id = 0; id < 64; id++) { // the app's own icon is created first, so it has the lowest id
            var find = new TrayIconId { hwnd = host, id = id }; find.size = (uint)Marshal.SizeOf(find);
            Rect at;
            if (Shell_NotifyIconGetRect(ref find, out at) < 0) continue;
            if (host == trayWindow && id == trayId && DateTime.Now - trayAt < TimeSpan.FromSeconds(5)) return;
            var d = new TrayIcon { hwnd = host, id = id, flags = 2 | 4, icon = icon, tip = "Claude Duo" }; // icon + tooltip
            d.size = (uint)Marshal.SizeOf(d);
            bool ok = Shell_NotifyIcon(1, ref d);
            if (host != trayWindow || id != trayId) Log("tray icon " + (ok ? "updated" : "could not be updated"));
            trayWindow = host; trayId = id; trayAt = DateTime.Now;
            return;
        }
    }

    static void SetIcon(IntPtr w, int which, IntPtr icon) {
        IntPtr cur;
        if (icon == IntPtr.Zero || SendMessageTimeout(w, 0x7F, (IntPtr)which, IntPtr.Zero, 2, 500, out cur) == IntPtr.Zero || cur == icon) return;
        SendMessageTimeout(w, 0x80, (IntPtr)which, icon, 2, 500, out cur);
    }

    static readonly Guid AppModel = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    static void SetIdentity(IntPtr w) {
        Guid iid = typeof(IPropertyStore).GUID; IPropertyStore store;
        Marshal.ThrowExceptionForHR(SHGetPropertyStoreForWindow(w, ref iid, out store));
        try {
            if (Get(store, 5) == AppId) return;
            string exe = Application.ExecutablePath;
            Set(store, 2, "\"" + exe + "\""); Set(store, 3, exe + ",0"); Set(store, 4, "Claude Duo"); Set(store, 5, AppId);
            store.Commit();
        } finally { Marshal.ReleaseComObject(store); }
    }
    static string Get(IPropertyStore s, uint id) {
        var k = new PropertyKey { fmtid = AppModel, pid = id }; var v = new PropVariant();
        s.GetValue(ref k, out v);
        try { return v.vt == 31 ? Marshal.PtrToStringUni(v.p) : null; } finally { PropVariantClear(ref v); }
    }
    static void Set(IPropertyStore s, uint id, string text) {
        var k = new PropertyKey { fmtid = AppModel, pid = id }; var v = new PropVariant { vt = 31, p = Marshal.StringToCoTaskMemUni(text) };
        try { Marshal.ThrowExceptionForHR(s.SetValue(ref k, ref v)); } finally { PropVariantClear(ref v); }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)] struct PropertyKey { public Guid fmtid; public uint pid; }
    [StructLayout(LayoutKind.Sequential)] struct PropVariant { public ushort vt, r1, r2, r3; public IntPtr p, p2; }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
        [PreserveSig] int GetCount(out uint c);
        [PreserveSig] int GetAt(uint i, out PropertyKey k);
        [PreserveSig] int GetValue(ref PropertyKey k, out PropVariant v);
        [PreserveSig] int SetValue(ref PropertyKey k, ref PropVariant v);
        [PreserveSig] int Commit();
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct TrayIcon {
        public uint size; public IntPtr hwnd; public uint id, flags, message; public IntPtr icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string tip;
        public uint state, stateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string info;
        public uint version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string infoTitle;
        public uint infoFlags; public Guid guid; public IntPtr balloonIcon;
    }
    [StructLayout(LayoutKind.Sequential)] struct TrayIconId { public uint size; public IntPtr hwnd; public uint id; public Guid guid; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern bool Shell_NotifyIcon(uint action, ref TrayIcon d);
    [DllImport("shell32.dll")] static extern int Shell_NotifyIconGetRect(ref TrayIconId id, out Rect r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder s, int n);
    delegate bool EnumProc(IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr w, uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr w);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr w, uint m, IntPtr a, IntPtr b, uint flags, uint ms, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, [Out] IntPtr[] icons, [Out] uint[] ids, uint count, uint flags);
    [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr w, ref Guid iid, out IPropertyStore store);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant v);
}
