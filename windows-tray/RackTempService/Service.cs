using System.Diagnostics;
using System.ServiceProcess;
using System.Text;

namespace RackTempService;

// The "RackTemp" Windows service: keeps the backend running. Same steps as the
// Docker container on every start: bring the database up to date, then start
// the app. Installed as <install folder>\service\RackTempService.exe.
internal sealed class Service : ServiceBase
{
    private static readonly TimeSpan StopTimeout = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan MaxRestartDelay = TimeSpan.FromSeconds(60);

    private readonly CancellationTokenSource _stopping = new();
    private readonly ServiceLog _log = new();
    private Task _worker = Task.CompletedTask;

    public Service()
    {
        ServiceName = "RackTemp";
        CanShutdown = true;
    }

    protected override void OnStart(string[] args) => _worker = Task.Run(RunAsync);

    protected override void OnStop() => StopWorker();

    // Windows is shutting down: OnStop isn't called in that case.
    protected override void OnShutdown() => StopWorker();

    private void StopWorker()
    {
        RequestAdditionalTime((int)StopTimeout.TotalMilliseconds + 5000);
        _stopping.Cancel();
        _worker.Wait();
        _log.Dispose();
    }

    private async Task RunAsync()
    {
        var delay = TimeSpan.FromSeconds(1);
        while (!_stopping.IsCancellationRequested)
        {
            var startedAt = Stopwatch.GetTimestamp();
            try
            {
                // The app isn't started on a database that couldn't be updated.
                var exitCode = await RunNodeAsync(@"node_modules\prisma\build\index.js", "db", "push");
                if (exitCode == 0) exitCode = await RunNodeAsync(@"dist\index.js");
                if (_stopping.IsCancellationRequested) return;
                _log.Write($"[service] stopped with exit code {exitCode}");
            }
            catch (Exception ex)
            {
                if (_stopping.IsCancellationRequested) return;
                _log.Write($"[service] {ex}");
            }

            // The app also exits on purpose to restart (after a restore): only
            // wait longer and longer when it keeps failing right away.
            if (Stopwatch.GetElapsedTime(startedAt) > TimeSpan.FromMinutes(1)) delay = TimeSpan.FromSeconds(1);
            _log.Write($"[service] starting again in {delay.TotalSeconds:0} s");
            try
            {
                await Task.Delay(delay, _stopping.Token);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            delay = delay * 2 < MaxRestartDelay ? delay * 2 : MaxRestartDelay;
        }
    }

    private async Task<int> RunNodeAsync(params string[] args)
    {
        var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, ".."));
        var info = new ProcessStartInfo(Path.Combine(root, "node", "node.exe"), args)
        {
            WorkingDirectory = Path.Combine(root, "backend"),
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        // The tray app runs as a normal user and can't read the data folder, so
        // the setup token goes in a folder of its own (see LockDownDataFolder in
        // installer.iss, SetupTokenPath in MainForm.cs).
        info.Environment["SETUP_TOKEN_DIR"] = Path.Combine(ServiceLog.Folder, "setup");
        // Windows has no SIGTERM: the app stops when its standard input closes
        // (backend/src/shutdown.ts). That also happens if this process dies.
        info.Environment["STOP_ON_STDIN_END"] = "1";

        using var process = new Process { StartInfo = info };
        process.OutputDataReceived += (_, e) => { if (e.Data != null) _log.Write(e.Data); };
        process.ErrorDataReceived += (_, e) => { if (e.Data != null) _log.Write(e.Data); };
        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();

        try
        {
            await process.WaitForExitAsync(_stopping.Token);
        }
        catch (OperationCanceledException)
        {
            process.StandardInput.Close();
            using var timeout = new CancellationTokenSource(StopTimeout);
            try
            {
                await process.WaitForExitAsync(timeout.Token);
            }
            catch (OperationCanceledException)
            {
                _log.Write("[service] did not stop in time, ending it");
                process.Kill(entireProcessTree: true);
                await process.WaitForExitAsync();
            }
        }
        return process.ExitCode;
    }
}
