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
    private readonly Panel webullPanel = new Panel();
    private readonly WebView2 webullBrowser = new WebView2();
    private readonly WebView2 dilutionBrowser = new WebView2();
    private readonly WebView2 yahooBrowser = new WebView2();
    private readonly Label webullStatus = new Label();
    private readonly Button webullTab = new Button();
    private readonly Button dilutionTab = new Button();
    private readonly Button yahooTab = new Button();
    private readonly Button siteBack = new Button();
    private readonly Button siteForward = new Button();
    private readonly Button siteMinimize = new Button();
    private Task webullInitialization;
    private Task dilutionInitialization;
    private Task yahooInitialization;
    private string selectedSite = "dilution";
    private bool siteHeightSet;
    private bool siteMinimized;
    private int expandedSiteHeight;
    private readonly LoadingPanel loading;
    private readonly Form loadingOverlay;
    private bool transitioning;
    private bool closingSafely;
    private bool allowClose;
    private TaskCompletionSource<bool> closeFlush;
    private Form closePopup;
    private Label closeMessage;
    private string closeStage;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    public DashboardWindow()
    {
        Text = "Track Dashboard";
        WindowState = FormWindowState.Maximized;
        Icon = new Icon(Path.Combine(root, "output", "imagegen", "track-study-icon.ico"));
        BackColor = Color.FromArgb(11, 19, 32);
        loading = new LoadingPanel(Path.Combine(root, "output", "imagegen", "track-study-icon-256.png"));
        browser.Dock = DockStyle.None;
        Controls.Add(browser);
        webullPanel.Dock = DockStyle.Bottom;
        webullPanel.Height = 500;
        webullPanel.Visible = false;
        webullPanel.BackColor = Color.FromArgb(22, 33, 51);
        var webullHeader = new Panel { Dock = DockStyle.Top, Height = 42 };
        siteMinimize.Dock = DockStyle.Right;
        siteMinimize.Width = 42;
        siteMinimize.Text = "−";
        siteMinimize.ForeColor = Color.White;
        siteMinimize.FlatStyle = FlatStyle.Flat;
        siteMinimize.Cursor = Cursors.Default;
        siteMinimize.AccessibleName = "Minimizar panel web";
        siteMinimize.Click += delegate { SetSiteMinimized(!siteMinimized); };
        siteBack.Dock = DockStyle.Right;
        siteBack.Width = 42;
        siteBack.Text = "←";
        siteBack.ForeColor = Color.White;
        siteBack.FlatStyle = FlatStyle.Flat;
        siteBack.Cursor = Cursors.Default;
        siteBack.AccessibleName = "Volver a la página anterior";
        siteBack.Click += delegate
        {
            WebView2 activeBrowser = selectedSite == "dilution" ? dilutionBrowser : selectedSite == "yahoo" ? yahooBrowser : webullBrowser;
            if (activeBrowser.CoreWebView2 != null && activeBrowser.CoreWebView2.CanGoBack) activeBrowser.CoreWebView2.GoBack();
        };
        siteForward.Dock = DockStyle.Right;
        siteForward.Width = 42;
        siteForward.Text = "→";
        siteForward.ForeColor = Color.White;
        siteForward.FlatStyle = FlatStyle.Flat;
        siteForward.Cursor = Cursors.Default;
        siteForward.AccessibleName = "Avanzar a la página siguiente";
        siteForward.Click += delegate
        {
            WebView2 activeBrowser = selectedSite == "dilution" ? dilutionBrowser : selectedSite == "yahoo" ? yahooBrowser : webullBrowser;
            if (activeBrowser.CoreWebView2 != null && activeBrowser.CoreWebView2.CanGoForward) activeBrowser.CoreWebView2.GoForward();
        };
        webullStatus.Dock = DockStyle.Fill;
        webullStatus.ForeColor = Color.White;
        webullStatus.TextAlign = ContentAlignment.MiddleLeft;
        webullStatus.Padding = new Padding(10, 0, 0, 0);
        webullTab.Text = "Webull";
        dilutionTab.Text = "Dilution Tracker";
        yahooTab.Text = "Yahoo Finance";
        foreach (Button tab in new Button[] { dilutionTab, webullTab, yahooTab })
        {
            tab.Dock = DockStyle.Left;
            tab.Width = tab == webullTab ? 100 : 150;
            tab.FlatStyle = FlatStyle.Flat;
            tab.ForeColor = Color.White;
            tab.Cursor = Cursors.Default;
            tab.FlatAppearance.BorderSize = 0;
        }
        webullTab.Click += delegate { OpenSite("webull"); };
        dilutionTab.Click += delegate { OpenSite("dilution"); };
        yahooTab.Click += delegate { OpenSite("yahoo"); };
        dilutionTab.BackColor = Color.FromArgb(38, 60, 89);
        webullTab.BackColor = yahooTab.BackColor = Color.FromArgb(22, 33, 51);
        webullHeader.Controls.Add(webullStatus);
        webullHeader.Controls.Add(siteBack);
        webullHeader.Controls.Add(siteForward);
        webullHeader.Controls.Add(siteMinimize);
        webullHeader.Controls.Add(yahooTab);
        webullHeader.Controls.Add(webullTab);
        webullHeader.Controls.Add(dilutionTab);
        webullBrowser.Dock = DockStyle.Fill;
        dilutionBrowser.Dock = DockStyle.Fill;
        yahooBrowser.Dock = DockStyle.Fill;
        var siteContent = new Panel { Dock = DockStyle.Fill };
        siteContent.Controls.Add(webullBrowser);
        siteContent.Controls.Add(dilutionBrowser);
        siteContent.Controls.Add(yahooBrowser);
        webullPanel.Controls.Add(siteContent);
        webullPanel.Controls.Add(webullHeader);
        int dragStartY = 0;
        int dragStartHeight = 0;
        bool resizingSite = false;
        MouseEventHandler startResize = delegate(object gripSender, MouseEventArgs mouse)
        {
            if (mouse.Button != MouseButtons.Left) return;
            dragStartY = Cursor.Position.Y;
            dragStartHeight = webullPanel.Height;
            resizingSite = false;
            ((Control)gripSender).Capture = true;
        };
        MouseEventHandler resize = delegate(object gripSender, MouseEventArgs mouse)
        {
            if (!((Control)gripSender).Capture || mouse.Button != MouseButtons.Left) return;
            if (siteMinimized) return;
            if (!resizingSite && Math.Abs(Cursor.Position.Y - dragStartY) < SystemInformation.DragSize.Height) return;
            resizingSite = true;
            int height = dragStartHeight + dragStartY - Cursor.Position.Y;
            webullPanel.Height = Math.Max(150, Math.Min(Math.Max(150, ClientSize.Height - 150), height));
        };
        MouseEventHandler stopResize = delegate(object gripSender, MouseEventArgs mouse)
        {
            var handle = (Control)gripSender;
            if (mouse.Button != MouseButtons.Left || !handle.Capture) return;
            handle.Capture = false;
            if (!resizingSite && Math.Abs(Cursor.Position.Y - dragStartY) < SystemInformation.DragSize.Height)
                SetSiteMinimized(!siteMinimized);
        };
        foreach (Control handle in new Control[] { webullHeader, webullStatus })
        {
            handle.Cursor = Cursors.SizeNS;
            handle.MouseDown += startResize;
            handle.MouseMove += resize;
            handle.MouseUp += stopResize;
        }
        Controls.Add(webullPanel);
        webullPanel.BringToFront();
        webullPanel.SizeChanged += delegate { ResizeDashboardBrowser(); };
        webullPanel.VisibleChanged += delegate { ResizeDashboardBrowser(); };
        loading.Dock = DockStyle.Fill;
        loadingOverlay = new LoadingOverlay();
        loadingOverlay.Controls.Add(loading);
        LocationChanged += delegate { PositionLoadingOverlay(); };
        Resize += delegate { PositionLoadingOverlay(); ResizeDashboardBrowser(); };
        ResizeDashboardBrowser();
        Shown += Start;
        FormClosing += CloseSafely;
        FormClosed += delegate { StopServer(); };
    }

    private void ResizeDashboardBrowser()
    {
        int siteHeight = webullPanel.Visible ? webullPanel.Height : 0;
        browser.SetBounds(0, 0, ClientSize.Width, Math.Max(0, ClientSize.Height - siteHeight));
    }

    private void SetSiteMinimized(bool minimized)
    {
        if (siteMinimized == minimized) return;
        siteMinimized = minimized;
        if (minimized)
        {
            expandedSiteHeight = webullPanel.Height;
            webullPanel.Height = 42;
        }
        else
        {
            webullPanel.Height = Math.Max(150, Math.Min(Math.Max(150, ClientSize.Height - 150), expandedSiteHeight));
        }
        siteMinimize.Text = minimized ? "+" : "−";
        siteMinimize.AccessibleName = minimized ? "Restaurar panel web" : "Minimizar panel web";
        webullStatus.Cursor = minimized ? Cursors.Default : Cursors.SizeNS;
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
                if (!message.Source.StartsWith("http://127.0.0.1:8765/", StringComparison.Ordinal)) return;
                string value = message.TryGetWebMessageAsString();
                if (value == "site-preload")
                {
                    if (!siteHeightSet)
                    {
                        webullPanel.Height = Math.Max(200, ClientSize.Height / 2);
                        siteHeightSet = true;
                        SetSiteMinimized(true);
                    }
                    webullPanel.Visible = true;
                    PreloadSites();
                    return;
                }
                if (value == "site-hide")
                {
                    webullPanel.Visible = false;
                    return;
                }
                if (value == "site-open:panel")
                {
                    OpenSite(selectedSite ?? "dilution");
                    return;
                }
                if (value == "site-open:webull" || value == "site-open:dilution" || value == "site-open:yahoo")
                {
                    OpenSite(value.Substring("site-open:".Length));
                    return;
                }
                if (value == "dashboard-close-save-ok") { if (closeFlush != null) closeFlush.TrySetResult(true); return; }
                if (value == "dashboard-close-save-failed") { if (closeFlush != null) closeFlush.TrySetResult(false); return; }
                if (loading.IsDisposed) return;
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

    private async Task InitializeSiteBrowser(WebView2 siteBrowser, string url)
    {
        var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, ".cache", "webull-profile"));
        await siteBrowser.EnsureCoreWebView2Async(environment);
        siteBrowser.CoreWebView2.Navigate(url);
    }

    private Task GetSiteInitialization(string site)
    {
        if (site == "webull")
            return webullInitialization ?? (webullInitialization = InitializeSiteBrowser(webullBrowser, "https://app.webull.com/stocks"));
        if (site == "dilution")
            return dilutionInitialization ?? (dilutionInitialization = InitializeSiteBrowser(dilutionBrowser, "https://dilutiontracker.com/"));
        return yahooInitialization ?? (yahooInitialization = InitializeSiteBrowser(yahooBrowser, "https://finance.yahoo.com/"));
    }

    private void ResetSiteInitialization(string site, Task task)
    {
        if (site == "webull" && webullInitialization == task) webullInitialization = null;
        else if (site == "dilution" && dilutionInitialization == task) dilutionInitialization = null;
        else if (site == "yahoo" && yahooInitialization == task) yahooInitialization = null;
    }

    private async void PreloadSites()
    {
        foreach (string site in new string[] { "dilution", "webull", "yahoo" })
        {
            Task task = GetSiteInitialization(site);
            try { await task; }
            catch { ResetSiteInitialization(site, task); }
        }
    }

    private async void OpenSite(string site)
    {
        if (!siteHeightSet)
        {
            webullPanel.Height = Math.Max(200, ClientSize.Height / 2);
            siteHeightSet = true;
        }
        webullPanel.Visible = true;
        if (siteMinimized) SetSiteMinimized(false);
        selectedSite = site;
        webullStatus.Text = "";
        webullTab.BackColor = site == "webull" ? Color.FromArgb(38, 60, 89) : Color.FromArgb(22, 33, 51);
        dilutionTab.BackColor = site == "dilution" ? Color.FromArgb(38, 60, 89) : Color.FromArgb(22, 33, 51);
        yahooTab.BackColor = site == "yahoo" ? Color.FromArgb(38, 60, 89) : Color.FromArgb(22, 33, 51);
        webullBrowser.Visible = site == "webull";
        dilutionBrowser.Visible = site == "dilution";
        yahooBrowser.Visible = site == "yahoo";
        Task initialization = GetSiteInitialization(site);
        try
        {
            await initialization;
        }
        catch (Exception ex)
        {
            ResetSiteInitialization(site, initialization);
            if (selectedSite == site) webullStatus.Text = "No se pudo abrir la página: " + ex.Message;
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

    private void SetCloseStage(string text)
    {
        closeStage = text;
        if (closeMessage != null && !closeMessage.IsDisposed) closeMessage.Text = text;
    }

    private void ShowClosePopup()
    {
        if (!closingSafely || IsDisposed || closePopup != null) return;
        closePopup = new Form();
        closePopup.Text = "Cerrando Track Dashboard";
        closePopup.StartPosition = FormStartPosition.CenterParent;
        closePopup.FormBorderStyle = FormBorderStyle.FixedDialog;
        closePopup.ControlBox = false;
        closePopup.ShowInTaskbar = false;
        closePopup.ClientSize = new Size(420, 108);
        closePopup.BackColor = Color.FromArgb(22, 33, 51);
        closeMessage = new Label();
        closeMessage.Text = closeStage;
        closeMessage.ForeColor = Color.FromArgb(220, 232, 245);
        closeMessage.SetBounds(18, 16, 384, 40);
        var progress = new ProgressBar();
        progress.SetBounds(18, 68, 384, 12);
        progress.Style = ProgressBarStyle.Marquee;
        progress.MarqueeAnimationSpeed = 25;
        closePopup.Controls.Add(closeMessage);
        closePopup.Controls.Add(progress);
        closePopup.Show(this);
    }

    private void CloseClosePopup()
    {
        if (closePopup == null) return;
        closePopup.Close();
        closePopup.Dispose();
        closePopup = null;
        closeMessage = null;
    }

    private async void CloseSafely(object sender, FormClosingEventArgs e)
    {
        if (allowClose || server == null || server.HasExited) return;
        e.Cancel = true;
        if (closingSafely) return;
        closingSafely = true;
        browser.Enabled = false;
        string previousTitle = Text;
        Text = "Track Dashboard · Guardando y terminando procesos...";
        SetCloseStage("Guardando cambios de la Watchlist y las alarmas...");
        var showPopup = new Timer { Interval = 350 };
        showPopup.Tick += delegate { showPopup.Stop(); ShowClosePopup(); };
        showPopup.Start();
        try
        {
            if (browser.CoreWebView2 != null)
            {
                closeFlush = new TaskCompletionSource<bool>();
                await browser.CoreWebView2.ExecuteScriptAsync("Promise.all([window.trackFlushWatchlist ? window.trackFlushWatchlist() : true, window.trackFlushAlarms ? window.trackFlushAlarms() : true]).then(results => chrome.webview.postMessage(results.every(Boolean) ? 'dashboard-close-save-ok' : 'dashboard-close-save-failed')).catch(() => chrome.webview.postMessage('dashboard-close-save-failed')); void 0;");
                Task finished = await Task.WhenAny(closeFlush.Task, Task.Delay(TimeSpan.FromSeconds(15)));
                if (finished != closeFlush.Task || !await closeFlush.Task)
                    throw new Exception("No se ha podido confirmar que la Watchlist y las alarmas estén guardadas. La aplicación permanecerá abierta.");
            }
            SetCloseStage("Guardando el avance de los estudios y terminando las operaciones activas...");
            using (var client = new WebClient { Proxy = null })
            {
                client.Headers["Origin"] = "http://127.0.0.1:8765";
                client.Headers[HttpRequestHeader.ContentType] = "application/json";
                await client.UploadStringTaskAsync("http://127.0.0.1:8765/api/desktop-drain", "POST", "{}");
            }
            allowClose = true;
            showPopup.Stop();
            CloseClosePopup();
            Close();
        }
        catch (Exception ex)
        {
            showPopup.Stop();
            CloseClosePopup();
            MessageBox.Show(this, ex.Message, "No se pudo cerrar con seguridad", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            browser.Enabled = true;
            Text = previousTitle;
            closingSafely = false;
        }
        finally { showPopup.Stop(); showPopup.Dispose(); CloseClosePopup(); closeFlush = null; }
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
