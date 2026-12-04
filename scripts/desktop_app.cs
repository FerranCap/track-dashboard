using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class DashboardWindow : Form
{
    private readonly string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
    private Process server;
    private readonly WebView2 browser = new WebView2();
    private readonly LoadingPanel loading;
    private readonly Form loadingOverlay;
    private bool transitioning;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    public DashboardWindow()
    {
        Text = "Track Dashboard";
        WindowState = FormWindowState.Maximized;
        Icon = new Icon(Path.Combine(root, "output", "imagegen", "track-study-icon.ico"));
        BackColor = Color.FromArgb(11, 19, 32);
        loading = new LoadingPanel(Path.Combine(root, "output", "imagegen", "track-study-icon-256.png"));
        browser.Dock = DockStyle.Fill;
        Controls.Add(browser);
        loading.Dock = DockStyle.Fill;
        loadingOverlay = new LoadingOverlay();
        loadingOverlay.Controls.Add(loading);
        LocationChanged += delegate { PositionLoadingOverlay(); };
        Resize += delegate { PositionLoadingOverlay(); };
        Shown += Start;
        FormClosed += delegate { StopServer(); };
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        try
        {
            int dark = 1;
            int caption = ColorTranslator.ToWin32(Color.FromArgb(11, 19, 32));
            int border = ColorTranslator.ToWin32(Color.FromArgb(36, 54, 74));
            int text = ColorTranslator.ToWin32(Color.FromArgb(220, 232, 245));
            DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            DwmSetWindowAttribute(Handle, 35, ref caption, sizeof(int));
            DwmSetWindowAttribute(Handle, 34, ref border, sizeof(int));
            DwmSetWindowAttribute(Handle, 36, ref text, sizeof(int));
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
    }

    private async void Start(object sender, EventArgs e)
    {
        try
        {
            PositionLoadingOverlay();
            loadingOverlay.Show(this);
            var start = new ProcessStartInfo("pythonw.exe", "\"" + Path.Combine(root, "scripts", "launch_desktop.py") + "\" --server-only --parent-pid " + Process.GetCurrentProcess().Id);
            start.WorkingDirectory = root;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            server = Process.Start(start);
            bool ready = false;
            for (int attempt = 0; attempt < 300; attempt++)
            {
                if (server.HasExited) throw new Exception("The local service could not start. Close any other Track Dashboard window and try again.");
                try
                {
                    using (var client = new WebClient { Proxy = null })
                        ready = (await client.DownloadStringTaskAsync("http://127.0.0.1:8765/api/desktop-health")).Contains("track-dashboard");
                }
                catch (WebException) { }
                if (ready) break;
                await Task.Delay(200);
            }
            if (!ready) throw new Exception("The local service did not start in time.");
            loading.SetProgress(1, "Preparando la ventana...");
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, ".cache", "native-profile"));
            await browser.EnsureCoreWebView2Async(environment);
            browser.CoreWebView2.WebMessageReceived += delegate(object messageSender, CoreWebView2WebMessageReceivedEventArgs message)
            {
                if (!message.Source.StartsWith("http://127.0.0.1:8765/", StringComparison.Ordinal) || loading.IsDisposed) return;
                string value = message.TryGetWebMessageAsString();
                if (value == "dashboard-data-loaded") loading.SetProgress(3, "Procesando los datos...");
                else if (value == "dashboard-rendering") loading.SetProgress(4, "Preparando el panel...");
                else if (value == "dashboard-ready")
                {
                    loading.SetProgress(5, "Listo");
                    var finish = new Timer { Interval = 200 };
                    finish.Tick += delegate { finish.Stop(); finish.Dispose(); ShowDashboard(); };
                    finish.Start();
                }
                else if (value == "dashboard-error") ShowDashboard();
            };
            browser.CoreWebView2.NavigationCompleted += delegate(object navSender, CoreWebView2NavigationCompletedEventArgs navigation)
            {
                if (!navigation.IsSuccess) ShowDashboard();
            };
            loading.SetProgress(2, "Cargando la interfaz y los datos...");
            browser.CoreWebView2.Navigate("http://127.0.0.1:8765/index.html");
            await Task.Delay(TimeSpan.FromSeconds(60));
            if (!IsDisposed && !transitioning && !loadingOverlay.IsDisposed)
            {
                loadingOverlay.Hide();
                MessageBox.Show(this, "El panel no ha terminado de cargar. Comprueba los datos y vuelve a abrir la aplicación.", "Track Dashboard", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                Close();
            }
        }
        catch (Exception ex)
        {
            try { File.WriteAllText(Path.Combine(root, ".cache", "desktop-error.log"), ex.ToString()); }
            catch (IOException) { }
            if (!loadingOverlay.IsDisposed) loadingOverlay.Hide();
            MessageBox.Show(this, ex.Message, "Track Dashboard", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    private void PositionLoadingOverlay()
    {
        if (loadingOverlay == null || loadingOverlay.IsDisposed || !IsHandleCreated) return;
        if (WindowState == FormWindowState.Minimized)
        {
            if (loadingOverlay.Visible) loadingOverlay.Hide();
            return;
        }
        loadingOverlay.Bounds = RectangleToScreen(ClientRectangle);
        if (Visible && loadingOverlay.IsHandleCreated && !loadingOverlay.Visible) loadingOverlay.Show(this);
    }

    private void ShowDashboard()
    {
        if (IsDisposed || loadingOverlay.IsDisposed || transitioning) return;
        transitioning = true;
        loading.Stop();
        var transitionClock = Stopwatch.StartNew();
        var reveal = new Timer { Interval = 16 };
        reveal.Tick += delegate
        {
            if (IsDisposed || loadingOverlay.IsDisposed) { reveal.Stop(); reveal.Dispose(); return; }
            double progress = Math.Min(1, transitionClock.Elapsed.TotalMilliseconds / 700.0);
            double compression;
            double lift;
            if (progress < 0.32)
            {
                double squeeze = progress / 0.32;
                compression = 1 - Math.Pow(1 - squeeze, 2);
                lift = 0;
            }
            else
            {
                double release = (progress - 0.32) / 0.68;
                compression = Math.Pow(Math.Max(0, 1 - release / 0.25), 2);
                lift = 1 - Math.Pow(1 - release, 2);
            }
            loading.SetSquash(compression);
            if (lift > 0) ((LoadingOverlay)loadingOverlay).RevealUpwards(lift);
            if (progress >= 1)
            {
                reveal.Stop();
                reveal.Dispose();
                loadingOverlay.Close();
                loadingOverlay.Dispose();
            }
        };
        reveal.Start();
    }

    private void StopServer()
    {
        if (server == null) return;
        try { if (!server.HasExited) server.Kill(); }
        catch (InvalidOperationException) { }
        server.Dispose();
    }

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new DashboardWindow());
    }
}

internal sealed class LoadingOverlay : Form
{
    public LoadingOverlay()
    {
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        StartPosition = FormStartPosition.Manual;
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    public void RevealUpwards(double progress)
    {
        Rectangle bounds = Owner.RectangleToScreen(Owner.ClientRectangle);
        int offset = (int)Math.Ceiling(bounds.Height * progress);
        Bounds = new Rectangle(bounds.X, bounds.Y - offset, bounds.Width, bounds.Height);
        var region = new Region(new Rectangle(0, offset, bounds.Width, Math.Max(0, bounds.Height - offset)));
        Region previous = Region;
        Region = region;
        if (previous != null) previous.Dispose();
    }
}

internal sealed class LoadingPanel : Panel
{
    private readonly Image logo;
    private readonly Timer timer = new Timer();
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private string status = "Iniciando el servicio local...";
    private int completedStages;
    private double? stoppedWave;
    private float squash;

    public LoadingPanel(string imagePath)
    {
        DoubleBuffered = true;
        BackColor = Color.FromArgb(11, 19, 32);
        logo = Image.FromFile(imagePath);
        timer.Interval = 30;
        timer.Tick += delegate { Invalidate(); };
        timer.Start();
    }

    public void Stop()
    {
        stoppedWave = Math.Max(0, Math.Sin(clock.Elapsed.TotalSeconds * Math.PI * 1.5));
        timer.Stop();
    }

    public void SetSquash(double amount)
    {
        squash = (float)Math.Max(0, Math.Min(1, amount));
        Invalidate();
    }

    public void SetProgress(int stages, string value) { completedStages = Math.Max(completedStages, stages); status = value; Invalidate(); }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
        e.Graphics.TranslateTransform(0, ClientSize.Height * 0.02f * squash);
        int size = 112;
        double wave = stoppedWave ?? Math.Max(0, Math.Sin(clock.Elapsed.TotalSeconds * Math.PI * 1.5));
        float x = (ClientSize.Width - size) / 2f;
        float y = (ClientSize.Height - size) / 2f - 28 - (float)(wave * 18);
        float logoWidth = size * (1 + 0.16f * squash);
        float logoHeight = size * (1 - 0.25f * squash);
        e.Graphics.DrawImage(logo, x - (logoWidth - size) / 2f, y + size - logoHeight, logoWidth, logoHeight);
        float barWidth = Math.Min(240, Math.Max(80, ClientSize.Width - 48));
        float barX = (ClientSize.Width - barWidth) / 2f;
        float barY = (ClientSize.Height + size) / 2f + 3;
        float progressWidth = barWidth * Math.Min(completedStages, 5) / 5f;
        using (var background = new SolidBrush(Color.FromArgb(32, 49, 68)))
        using (var progress = new SolidBrush(Color.FromArgb(53, 172, 235)))
        {
            e.Graphics.FillRectangle(background, barX, barY, barWidth, 4);
            e.Graphics.FillRectangle(progress, barX, barY, progressWidth, 4);
        }
        using (var font = new Font("Segoe UI", 10f, FontStyle.Regular))
        using (var brush = new SolidBrush(Color.FromArgb(155, 175, 198)))
        using (var format = new StringFormat { Alignment = StringAlignment.Center })
            e.Graphics.DrawString(status, font, brush, new RectangleF(0, barY + 18, ClientSize.Width, 30), format);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { timer.Dispose(); logo.Dispose(); }
        base.Dispose(disposing);
    }
}
