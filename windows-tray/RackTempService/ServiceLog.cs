using System.Text;

namespace RackTempService;

// %ProgramData%\RackTemp\service.log: what the app prints. A log that can't be
// written never stops the service.
internal sealed class ServiceLog : IDisposable
{
    public static readonly string Folder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "RackTemp");

    private const long MaxBytes = 10 * 1024 * 1024;

    private readonly object _lock = new();
    private StreamWriter? _writer;

    public ServiceLog()
    {
        try
        {
            var path = Path.Combine(Folder, "service.log");
            // At every start, so one older file is always kept.
            if (File.Exists(path) && new FileInfo(path).Length > MaxBytes)
                File.Move(path, path + ".1", overwrite: true);
            var stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
            _writer = new StreamWriter(stream, new UTF8Encoding(false)) { AutoFlush = true };
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
        }
    }

    public void Write(string line)
    {
        lock (_lock)
        {
            try
            {
                _writer?.WriteLine(line);
            }
            catch (IOException)
            {
                // Disk full: carry on without this line.
            }
        }
    }

    public void Dispose()
    {
        lock (_lock)
        {
            _writer?.Dispose();
            _writer = null;
        }
    }
}
