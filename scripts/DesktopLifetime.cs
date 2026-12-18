using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Windows PowerShell and PowerShell 7. The launcher alone owns the job handle.
public static class TokensCoworkDesktopLifetime
{
    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32", SetLastError = true)]
    private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);

    public static SafeFileHandle CreateJob()
    {
        var job = CreateJobObject(IntPtr.Zero, null);
        if (job.IsInvalid) throw new Win32Exception();
        // KILL_ON_JOB_CLOSE | SILENT_BREAKAWAY_OK. Never kill editors or other
        // independent programs opened by the user through Desktop.
        var limits = new JobLimits { Flags = 0x2000 | 0x1000 };
        if (SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) return job;
        var error = new Win32Exception();
        job.Dispose();
        throw error;
    }

    // Keep launch and attachment in one call so a PowerShell pipeline stop
    // cannot interrupt the script between the two operations.
    public static Process StartAttached(SafeFileHandle job, ProcessStartInfo start)
    {
        var app = Process.Start(start);
        try
        {
            if (!AssignProcessToJobObject(job, app.Handle)) throw new Win32Exception();
            return app;
        }
        catch
        {
            using (app)
            {
                if (!app.HasExited) app.Kill();
            }
            throw;
        }
    }

    private delegate bool Callback(IntPtr hwnd, IntPtr arg);
    [DllImport("user32")] private static extern bool EnumWindows(Callback callback, IntPtr arg);
    [DllImport("user32")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32")] private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32")] private static extern int GetWindowTextLength(IntPtr hwnd);
    [DllImport("user32")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32")] private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32")] public static extern bool IsWindow(IntPtr hwnd);

    public static bool Activate(Process app)
    {
        var window = app.MainWindowHandle;
        // MainWindowHandle excludes a window hidden in the notification area.
        if (window == IntPtr.Zero)
        {
            EnumWindows(delegate(IntPtr hwnd, IntPtr arg) {
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid != app.Id || GetWindowTextLength(hwnd) == 0) return true;
                var name = new StringBuilder(80);
                GetClassName(hwnd, name, name.Capacity);
                if (name.ToString() != "Chrome_WidgetWin_1") return true;
                window = hwnd;
                return false;
            }, IntPtr.Zero);
        }
        if (window == IntPtr.Zero) return false;
        if (IsIconic(window)) ShowWindowAsync(window, 9);
        else if (!IsWindowVisible(window)) ShowWindowAsync(window, 5);
        return SetForegroundWindow(window);
    }
}
