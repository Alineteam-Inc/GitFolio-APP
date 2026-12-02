use std::{
    fs,
    sync::{Arc, Mutex},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    utils::config::WindowConfig,
    AppHandle, Emitter, Manager, Runtime, Webview, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_positioner::{Position, WindowExt};
use tauri_plugin_updater::UpdaterExt;

// Under the tray icon: the menu bar is at the top on macOS, the taskbar at the bottom elsewhere.
#[cfg(target_os = "macos")]
const NEAR_TRAY: Position = Position::TrayCenter;
#[cfg(not(target_os = "macos"))]
const NEAR_TRAY: Position = Position::TrayBottomCenter;

const CLI_NAME: &str = if cfg!(windows) { "gitfolio.exe" } else { "gitfolio" };

/// The app's language as the user set it in General: "" to follow the device, else ko, en or ja.
static LANG: Mutex<String> = Mutex::new(String::new());

/// A gitfolio run, in the app's language when the user set one (GITFOLIO_LANG, which gitfolio takes
/// before the device's): gitfolio works the language out, so the app's words and its own match.
fn gitfolio_cmd(cli: &Path) -> Command {
    let mut cmd = Command::new(cli);
    let lang = LANG.lock().unwrap().clone();
    if !lang.is_empty() {
        cmd.env("GITFOLIO_LANG", lang);
    }
    cmd
}

/// The oldest gitfolio this app works with: 1.0.0, which keeps what the portfolio shows (config portfolio), as the
/// Portfolio section sets it; 0.9.0 on, it writes a portfolio over a file the user chose to replace (portfolio
/// --replace), as save_portfolio asks; 0.8.0 on, it logs in with GitHub and connects it (login --github, email
/// github), as the windows offer.
const MIN_CLI: [u32; 3] = [1, 0, 0];

/// The gitfolio bundled with the app (bundle.externalBin), next to this executable.
fn bundled() -> Result<PathBuf, String> {
    Ok(std::env::current_exe().map_err(|e| e.to_string())?.with_file_name(CLI_NAME))
}

/// The folders git hooks look in for gitfolio, in their order: PATH, then the CLI's hookFind list.
fn hook_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    // Windows: where the GitFolio CLI's own installer puts it, whether or not PATH has it yet.
    if let (true, Some(local)) = (cfg!(windows), std::env::var_os("LOCALAPPDATA").map(PathBuf::from)) {
        dirs.push(local.join("Programs").join("GitFolio"));
    }
    if let (true, Some(home)) = (cfg!(unix), std::env::var_os("HOME").map(PathBuf::from)) {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
        dirs.extend([".local/bin", "go/bin"].map(|d| home.join(d)));
    }
    dirs
}

/// What `gitfolio version --json` says. None from a gitfolio older than 0.6.0, which has no --json.
fn version_json(cli: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&gitfolio_cmd(cli).args(["version", "--json"]).output().ok()?.stdout).ok()
}

/// A gitfolio's version and whether an app bundles it (version_json).
fn version_of(cli: &Path) -> Option<(String, bool)> {
    let v = version_json(cli)?;
    Some((v["version"].as_str()?.to_string(), v["bundled"].as_bool()?))
}

/// The screen language the gitfolio in use works out from the device (version --json "lang": en, ko or
/// ja), "" when it cannot say: then English.
fn lang() -> String {
    let v = cli().ok().and_then(|(cli, _)| version_json(&cli));
    v.and_then(|v| v["lang"].as_str().map(str::to_string)).unwrap_or_default()
}

/// The tray menu's words: open, uninstall, quit.
fn menu_words(lang: &str) -> [&'static str; 3] {
    match lang {
        "ko" => ["GitFolio 열기", "GitFolio 제거…", "종료"],
        "ja" => ["GitFolioを開く", "GitFolioをアンインストール…", "終了"],
        _ => ["Open GitFolio", "Uninstall GitFolio…", "Quit"],
    }
}

fn update_words(lang: &str, new: &str, now: &str) -> (String, &'static str, &'static str) {
    match lang {
        "ko" => (format!("GitFolio {new}이(가) 나왔습니다. 지금 버전은 {now}입니다.\n지금 업데이트할까요? 업데이트한 뒤 GitFolio가 다시 시작됩니다."), "업데이트", "나중에"),
        "ja" => (format!("GitFolio {new}が公開されました。現在のバージョンは{now}です。\n今すぐアップデートしますか?アップデート後にGitFolioが再起動します。"), "アップデート", "後で"),
        _ => (format!("GitFolio {new} is out. You have {now}.\nUpdate now? GitFolio starts again after."), "Update", "Later"),
    }
}

/// A newer GitFolio from its releases (tauri.conf.json plugins.updater), offered in gitfolio's language: a
/// yes downloads it, checks its signature, installs it (on Linux, through the system's password prompt)
/// and starts it again; a no asks again the next day.
fn offer_update(app: &AppHandle) {
    let Some(update) = tauri::async_runtime::block_on(async { app.updater().ok()?.check().await.ok()? }) else {
        return;
    };
    attend(app, "about", true); // until it is updated, if not now
    let (text, yes, no) = update_words(&lang(), &update.version, &update.current_version);
    let asked = app.dialog().message(text).title("GitFolio").buttons(MessageDialogButtons::OkCancelCustom(yes.into(), no.into()));
    if asked.blocking_show() && tauri::async_runtime::block_on(update.download_and_install(|_, _| {}, || {})).is_ok() {
        app.restart();
    }
}

/// GitFolio's version and the newest release's, none when this one is the newest, as About checks.
#[tauri::command]
async fn app_update(app: AppHandle) -> Result<serde_json::Value, String> {
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    attend(&app, "about", update.is_some());
    Ok(serde_json::json!({"version": app.package_info().version.to_string(), "latest": update.map(|u| u.version)}))
}

/// Updates GitFolio as About asks: the newer release downloaded, its progress in the window as gitfolio's
/// is (`text`, the words for it), its signature checked, installed, then GitFolio started again. Not by a
/// development build, which runs from target/.
#[tauri::command]
async fn update_app(webview: Webview, text: String) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("This development build does not update itself.".into());
    }
    let app = webview.app_handle().clone();
    let Some(update) = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())? else {
        return Ok(());
    };
    let mut done = 0;
    let shown = |chunk: usize, total: Option<u64>| {
        done += chunk;
        let line = serde_json::json!({"progress": {"text": text, "done": done, "total": total.unwrap_or(0)}});
        let _ = app.emit_to(webview.label(), "progress", line.to_string());
    };
    update.download_and_install(shown, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
}

/// The tray menu, in gitfolio's language: Linux sends no tray click events, so it is the way to the
/// windows there.
fn tray_menu<R: Runtime, M: Manager<R>>(app: &M) -> tauri::Result<Menu<R>> {
    let [open, uninstall, quit] = menu_words(&lang());
    let open = MenuItem::with_id(app, "open", open, true, None::<&str>)?;
    let uninstall = MenuItem::with_id(app, "uninstall", uninstall, true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", quit, true, None::<&str>)?;
    Menu::with_items(app, &[&open, &uninstall, &quit])
}

/// "dev" (a build from source) or at least MIN_CLI.
fn new_enough(version: &str) -> bool {
    version == "dev" || version.split('.').map(|n| n.parse::<u32>().unwrap_or(0)).cmp(MIN_CLI).is_ge()
}

fn same(a: &Path, b: &Path) -> bool {
    matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// The gitfolio to run, and whether it is the bundled one `own`: the one git hooks find first in
/// `dirs`, as they run that one too and a computer should have one version. None found, the app's
/// own link, or another copy of the app's (moved, or a second one) means the bundled one. One
/// installed on its own (Homebrew, install.sh) is used when new enough, else it has to be updated.
fn find_cli(own: &Path, dirs: &[PathBuf]) -> Result<(PathBuf, bool), String> {
    let Some(found) = dirs.iter().map(|d| d.join(CLI_NAME)).find(|p| p.is_file()) else {
        return Ok((own.to_path_buf(), true));
    };
    if same(&found, own) {
        return Ok((own.to_path_buf(), true));
    }
    match version_of(&found) {
        Some((_, true)) => Ok((own.to_path_buf(), true)),
        Some((v, false)) if new_enough(&v) => Ok((found, false)),
        // As gitfolio's errors are, with a code (cliTooOld) the windows say in their own words.
        v => Err(serde_json::json!({"error": {"code": "cliTooOld", "message": format!(
            "The GitFolio CLI installed on this computer ({}) is {}, and GitFolio needs {} or newer. Update it from where it was installed (Homebrew, or the install script), or uninstall it so GitFolio uses its own.",
            found.display(),
            v.map_or("older than 0.6.0".to_string(), |(v, _)| v),
            MIN_CLI.map(|n| n.to_string()).join(".")
        )}})
        .to_string()),
    }
}

/// The gitfolio to run (see find_cli). A development build always runs the bundled one, built from
/// source by scripts/build-cli.sh, whatever is installed.
fn cli() -> Result<(PathBuf, bool), String> {
    let own = bundled()?;
    if cfg!(debug_assertions) {
        return Ok((own, true));
    }
    find_cli(&own, &hook_dirs())
}

/// Where the bundled gitfolio is linked for git hooks to find it: ~/.local/bin, in their list and
/// needing no admin. Needed on macOS only: Linux packages put it in /usr/bin, and the Windows installer
/// puts its folder on PATH (windows/hooks.nsh).
// ponytail: no AppImage, whose files go with it on quit: it would need a copy here, kept up to date.
#[cfg(unix)]
fn link_path() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/bin").join(CLI_NAME))
}

/// Links `own` at `at`, never over a gitfolio of its own: only a link to nothing (the app was moved or
/// deleted) or to another copy of the app's is replaced.
#[cfg(unix)]
fn link(own: &Path, at: &Path) -> std::io::Result<()> {
    if let Ok(m) = fs::symlink_metadata(at) {
        let another_app = || version_of(at).is_some_and(|(_, bundled)| bundled);
        if !m.file_type().is_symlink() || same(at, own) || (at.exists() && !another_app()) {
            return Ok(());
        }
        fs::remove_file(at)?;
    }
    if let Some(dir) = at.parent() {
        fs::create_dir_all(dir)?;
    }
    std::os::unix::fs::symlink(own, at)
}

/// Removes the link at `at` when it is to `own`.
#[cfg(unix)]
fn unlink(own: &Path, at: &Path) -> std::io::Result<()> {
    if fs::symlink_metadata(at).is_ok_and(|m| m.file_type().is_symlink()) && same(at, own) {
        fs::remove_file(at)?;
    }
    Ok(())
}

/// Where gitfolio's progress goes: the window that asked, as "progress" events.
type Progress = Option<(AppHandle, String)>;

/// The gitfolio waiting for the user at GitHub (login --github, email github: minutes), for cancel_github to end;
/// one at a time, a new one ending the one before.
static AT_GITHUB: Mutex<Option<Arc<Mutex<Child>>>> = Mutex::new(None);

fn waits_at_github(args: &[&str]) -> bool {
    args.contains(&"--github") || args == ["email", "github"]
}

/// Ends the gitfolio waiting at GitHub, when there is one: the user cancelled, or left its page.
#[tauri::command]
fn cancel_github() {
    if let Some(child) = AT_GITHUB.lock().unwrap().take() {
        let _ = child.lock().unwrap().kill();
    }
}

/// Runs gitfolio with --json: its JSON on success, its JSON error (or a message from one that could not
/// run) on failure. Its stdin is closed, so it asks nothing and, without a login, answers loginFirst.
/// Of what goes to stderr, the progress lines ({"progress": ...}) go to `progress`; the lines for
/// people only make the error when stdout has none.
fn run_cli(cli: &Path, args: &[&str], progress: Progress) -> Result<String, String> {
    let mut child = gitfolio_cmd(cli)
        .args(args)
        .arg("--json")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    // stderr is read on its own thread while stdout is read here, so neither pipe fills up and stops gitfolio.
    let stderr = child.stderr.take().expect("piped");
    let reader = std::thread::spawn(move || {
        let mut rest = String::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            match &progress {
                Some((app, window)) if line.starts_with(r#"{"progress""#) => {
                    let _ = app.emit_to(window.as_str(), "progress", line);
                }
                _ => rest += &(line + "\n"),
            }
        }
        rest
    });
    let mut out = child.stdout.take().expect("piped");
    let child = Arc::new(Mutex::new(child));
    if waits_at_github(args) {
        cancel_github();
        *AT_GITHUB.lock().unwrap() = Some(child.clone());
    }
    let mut stdout = String::new();
    let read = out.read_to_string(&mut stdout); // not under the child's lock: cancel_github ends it meanwhile
    AT_GITHUB.lock().unwrap().take_if(|c| Arc::ptr_eq(c, &child));
    read.map_err(|e| e.to_string())?;
    let ok = child.lock().unwrap().wait().map_err(|e| e.to_string())?.success();
    let stderr = reader.join().unwrap_or_default();
    match (ok, stdout.trim().is_empty()) {
        (true, _) => Ok(stdout),
        (false, true) => Err(stderr),
        (false, false) => Err(stdout),
    }
}

/// Whether a window may run this gitfolio command: not hook, mcp, update (the app updates its copy)
/// or uninstall (see uninstall), and init and login only as their steps without questions.
fn allowed(args: &[String]) -> bool {
    let has = |flag: &str| args.iter().any(|a| a == flag);
    match args.first().map(String::as_str) {
        Some("init") => has("--policy") || has("--scan"),
        Some("login") => has("--email") || has("--github"),
        // the portfolio's text only: a file is written by save_portfolio, where the user picks
        Some("portfolio") => args.len() == 1,
        Some(c) => [
            "logout", "whoami", "add", "remove", "scan", "sync", "status", "stats", "stack", "export", "deps", "config",
            "history", "email", "schedule", "version", "git", "work", "ignore",
        ]
        .contains(&c),
        None => false,
    }
}

/// Whether a path is in the HOME a development build is started with (a test one), both as they really
/// are: on macOS a temporary folder's /var is /private/var.
fn in_test_home(p: &Path) -> bool {
    let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    real(p).starts_with(real(&std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()))
}

/// Runs a gitfolio command for a window (see run_cli), its progress shown there.
#[tauri::command]
async fn gitfolio(webview: Webview, args: Vec<String>) -> Result<String, String> {
    if !allowed(&args) {
        return Err(format!("GitFolio does not run the GitFolio CLI command {}", args.join(" ")));
    }
    // A development build is started with a test HOME and a test server (GITFOLIO_API_URL, which its
    // gitfolio, built from source, takes): it logs in to that server only, never to aline.team itself.
    // It may add any repository, to be tried as it is, but removes hooks only from ones in that HOME: the
    // hooks are in the repository, and the gitfolio in real use relies on them in the others.
    if cfg!(debug_assertions) {
        if args[0] == "login" && std::env::var_os("GITFOLIO_API_URL").is_none() {
            return Err("This development build has no test server to log in to.".into());
        }
        // The daily sync is a job in this user's own launchd, which a test HOME does not separate: it would
        // run the GitFolio CLI in real use on the real data. It may be turned off, never on.
        if args[0] == "schedule" && args.get(1).is_some_and(|a| a != "off") {
            return Err("This development build does not turn the daily sync on: it would be a job of this computer's own, run on the real data.".into());
        }
        if args[0] == "remove" && !args.get(1).is_some_and(|p| in_test_home(Path::new(p))) {
            return Err("This development build removes only repositories in its test folder: the GitFolio CLI in real use relies on the others' hooks.".into());
        }
    }
    // The data policy, a text to read, comes from the bundled one when the one installed is too old to run:
    // the setup shows it first, before it says to update that one.
    let cli = match cli() {
        Err(_) if args[0] == "init" && args.iter().any(|a| a == "--policy") => bundled()?,
        found => found?.0,
    };
    let app = webview.app_handle().clone();
    let progress = Some((app.clone(), webview.label().to_string()));
    let out = run_cli(&cli, &args.iter().map(String::as_str).collect::<Vec<_>>(), progress)?;
    // What there is to look at, as the windows read it (see ATTENTION).
    match args[0].as_str() {
        "status" if args.len() == 1 => note_status(&app, &out),
        "stats" => note_type(&app, &out, webview.label() == "manage"),
        _ => {}
    }
    Ok(out)
}

/// Whether the bundled gitfolio may be linked: by a release, or by a development build started with a
/// temporary HOME (a test one), never over the gitfolio in real use.
#[cfg(unix)]
fn may_link() -> bool {
    let real = |p: PathBuf| p.canonicalize().unwrap_or(p);
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    !cfg!(debug_assertions) || real(home).starts_with(real(std::env::temp_dir()))
}

/// The gitfolio in use (see find_cli), for the windows: its path, whether it is the bundled one, and
/// whether git hooks find it: in a folder of theirs (Linux packages), or linked there (see install_cli).
/// On Windows its installer saw to it, on a PATH this app may have started too early to see.
#[tauri::command]
fn cli_status() -> Result<serde_json::Value, String> {
    let (path, bundled) = cli()?;
    let installed = !bundled || cfg!(windows) || hook_dirs().iter().any(|d| same(&d.join(CLI_NAME), &path));
    Ok(serde_json::json!({"path": path, "bundled": bundled, "installed": installed}))
}

/// Installs the bundled gitfolio for git hooks to find, as the user agreed in the setup: links it (see link).
#[tauri::command]
fn install_cli() -> Result<(), String> {
    #[cfg(unix)]
    {
        if !may_link() {
            return Err("This development build installs the GitFolio CLI only in its test folder.".into());
        }
        if let (Ok((own, true)), Some(at)) = (cli(), link_path()) {
            link(&own, &at).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Brings the gitfolio installed on its own, which git hooks run (see find_cli), to the newest release with
/// the bundled one (gitfolio update --path), as the setup does first: "null" when there is none. A
/// development build updates only one in its test folder: the others are in real use.
#[tauri::command]
async fn update_cli(webview: Webview) -> Result<String, String> {
    let own = bundled()?;
    let found = hook_dirs().into_iter().map(|d| d.join(CLI_NAME)).find(|p| p.is_file());
    let found = found.filter(|f| !same(f, &own) && !version_of(f).is_some_and(|(_, bundled)| bundled));
    let Some(found) = found.filter(|f| !cfg!(debug_assertions) || in_test_home(f)) else {
        return Ok("null".into());
    };
    let progress = Some((webview.app_handle().clone(), webview.label().to_string()));
    run_cli(&own, &["update", "--path", &found.to_string_lossy()], progress)
}

/// Opens a web page in the browser: an https address only, as the git download page gitfolio names.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err(format!("not a web page: {url}"));
    }
    #[cfg(target_os = "macos")]
    let mut open = Command::new("open");
    #[cfg(windows)]
    let mut open = Command::new("rundll32"); // the shell's own opener, with no command line to quote
    #[cfg(windows)]
    open.arg("url.dll,FileProtocolHandler");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut open = Command::new("xdg-open");
    open.arg(&url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// A folder the user picks in the system's own window (Finder, File Explorer), or none.
#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<PathBuf> {
    app.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok())
}

/// Saves what `gitfolio export` prints where the user picks in the system's own window, named
/// gitfolio-export-<date>.json to start with (the date is the window's, YYYY-MM-DD, as the app keeps no
/// calendar of its own); says where, or none when the user cancels.
#[tauri::command]
async fn export(app: AppHandle, date: String) -> Result<Option<PathBuf>, String> {
    if !date.chars().all(|c| c.is_ascii_digit() || c == '-') {
        return Err(format!("not a date: {date}"));
    }
    let picked = app.dialog().file().set_file_name(format!("gitfolio-export-{date}.json")).add_filter("JSON", &["json"]).blocking_save_file();
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    fs::write(&path, run_cli(&cli()?.0, &["export"], None)?).map_err(|e| e.to_string())?;
    Ok(Some(path))
}

/// Saves the user's portfolio (gitfolio portfolio) where the user picks in the system's own window, as Markdown to
/// edit or as a PDF: its JSON (path, missing), or none when the user cancels. A file there, which the user agreed to
/// replace in that window, is replaced only once the new one is written (--replace): one that fails leaves it be.
#[tauri::command]
async fn save_portfolio(webview: Webview, pdf: bool) -> Result<Option<String>, String> {
    let (ext, kind) = if pdf { ("pdf", "PDF") } else { ("md", "Markdown") };
    let picked = webview.app_handle().dialog().file().set_file_name(format!("portfolio.{ext}")).add_filter(kind, &[ext]).blocking_save_file();
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    let progress = Some((webview.app_handle().clone(), webview.label().to_string()));
    run_cli(&cli()?.0, &["portfolio", &path.to_string_lossy(), "--replace"], progress).map(Some)
}

/// Removes GitFolio. With the bundled gitfolio, `gitfolio uninstall` first (its hooks, the daily sync,
/// this device's sign-in, and with purge the data on this computer; never aline.team's) and its link.
/// A gitfolio installed on its own (Homebrew, install.sh) stays as it is, with its settings. Then the
/// app, when it runs from one: a development build runs from target/ and stays.
// ponytail: removes the app itself on macOS only; Windows and Linux packages have their own uninstallers.
#[tauri::command]
async fn uninstall(purge: bool) -> Result<String, String> {
    let mut done = "{}".to_string();
    if let Ok((cli, true)) = cli() {
        // A development build may have added repositories outside its test folder (see gitfolio): their
        // hooks stay, for the gitfolio in real use.
        if cfg!(debug_assertions) {
            let status: serde_json::Value = serde_json::from_str(&run_cli(&cli, &["status"], None)?).map_err(|e| e.to_string())?;
            let paths = status["repositories"].as_array().cloned().unwrap_or_default();
            if paths.iter().any(|r| !in_test_home(Path::new(r["path"].as_str().unwrap_or("")))) {
                return Err("This development build does not uninstall with repositories outside its test folder: the GitFolio CLI in real use relies on their hooks. Remove those first.".into());
            }
        }
        done = run_cli(&cli, if purge { &["uninstall", "--purge-local"] } else { &["uninstall"] }, None)?;
        #[cfg(unix)]
        if let Some(at) = link_path() {
            unlink(&cli, &at).map_err(|e| e.to_string())?;
        }
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // <name>.app/Contents/MacOS/<exe>
    let app = exe.parent().and_then(Path::parent).and_then(Path::parent).filter(|p| p.extension().is_some_and(|e| e == "app"));
    if let Some(app) = app {
        fs::remove_dir_all(app).map_err(|e| e.to_string())?;
    }
    Ok(done)
}

/// The tray icon as the window drew it (the user's developer type's picture, app.js), kept in the app's config
/// folder for the next start: width and height (u32, little-endian), then the RGBA pixels.
const TRAY_ICON: &str = "tray-icon.rgba";

/// The tray icon's picture without the dot: the developer type's, or none yet (the app's icon).
static TRAY_PICTURE: Mutex<Option<(Vec<u8>, u32, u32)>> = Mutex::new(None);

/// What there is to look at, by where: "overview" (repositories found, the last sync failed, or commits waiting on
/// something the user can do; note_status), "about" (a newer GitFolio) and "type" (the developer type changed since
/// it was shown; note_type). Any of them puts a red dot on the tray icon; the windows mark where (`attention` event).
static ATTENTION: Mutex<std::collections::BTreeSet<&'static str>> = Mutex::new(std::collections::BTreeSet::new());

/// The tray icon: its picture, with the dot when there is something to look at.
fn show_tray_icon(app: &AppHandle) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id("tray") else {
        return Ok(());
    };
    let picture = TRAY_PICTURE.lock().unwrap().clone();
    let Some((mut rgba, width, height)) = picture.or_else(|| app.default_window_icon().map(|i| (i.rgba().to_vec(), i.width(), i.height()))) else {
        return Ok(());
    };
    if !ATTENTION.lock().unwrap().is_empty() {
        dot(&mut rgba, width, height);
    }
    tray.set_icon(Some(tauri::image::Image::new_owned(rgba, width, height)))
}

/// A red dot in the top right corner of an RGBA picture, a third of it across, as an app's badge is.
fn dot(rgba: &mut [u8], width: u32, height: u32) {
    let r = width.min(height) as f32 / 6.0;
    let (cx, cy) = (width as f32 - r, r);
    for y in 0..height {
        for x in 0..width {
            let (dx, dy) = (x as f32 + 0.5 - cx, y as f32 + 0.5 - cy);
            if dx * dx + dy * dy <= r * r {
                let i = ((y * width + x) * 4) as usize;
                rgba[i..i + 4].copy_from_slice(&[0xff, 0x3b, 0x30, 0xff]); // macOS's system red
            }
        }
    }
}

/// Something to look at for `reason` (see ATTENTION), or no longer: the tray icon and the windows told when it changes.
fn attend(app: &AppHandle, reason: &'static str, on: bool) {
    let changed = {
        let mut now = ATTENTION.lock().unwrap();
        if on { now.insert(reason) } else { now.remove(reason) }
    };
    if changed {
        let _ = show_tray_icon(app);
        let _ = app.emit("attention", attention());
    }
}

/// Where there is something to look at now (see ATTENTION), for a window opened meanwhile.
#[tauri::command]
fn attention() -> Vec<&'static str> {
    ATTENTION.lock().unwrap().iter().copied().collect()
}

/// What gitfolio's status (status --json, of all) has for Overview, by kind, each as [key, what names it]: repositories
/// found and not collected, the last sync's failure, and emails with commits waiting on them the user can do
/// something about (not "none": aline.team takes nothing by it, so there is nothing to do). None for no status.
type Notices = [(&'static str, Vec<(String, String)>); 3];
fn status_notices(status: &str) -> Option<Notices> {
    let s = serde_json::from_str::<serde_json::Value>(status).ok()?;
    let list = |k: &str| s[k].as_array().cloned().unwrap_or_default();
    let repositories = list("newRepositories").iter().filter_map(|r| Some((r["path"].as_str()?.into(), r["name"].as_str()?.into()))).collect();
    let error = s["lastSyncError"].as_str().filter(|e| !e.is_empty()).map(|e| (e.to_string(), e.to_string()));
    let mut emails: Vec<(String, String)> = list("waiting").iter().filter(|w| w["verifyBy"] != "none")
        .filter_map(|w| w["email"].as_str()).map(|e| (e.into(), e.into())).collect();
    emails.sort();
    emails.dedup();
    Some([("repositories", repositories), ("sync", error.into_iter().collect()), ("waiting", emails)])
}

/// gitfolio's status (of all) as read: Overview's dot (ATTENTION) while it has something, and a notification of
/// what is new in it (notify_new).
fn note_status(app: &AppHandle, status: &str) {
    let Some(notices) = status_notices(status) else {
        return;
    };
    attend(app, "overview", notices.iter().any(|(_, now)| !now.is_empty()));
    for (kind, now) in notices {
        notify_new(app, kind, now);
    }
}

/// What the user was told by a notification, by kind, kept in the app's config folder: each thing once, and again
/// only after it was gone.
const NOTIFIED: &str = "notified.json";

/// Of the things of `kind` there are `now` ([key, what names it]), those not told yet; `now` kept as told.
fn untold(dir: &Path, kind: &str, now: &[(String, String)]) -> Vec<String> {
    let file = dir.join(NOTIFIED);
    let mut told: serde_json::Map<String, serde_json::Value> = fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let before = told.get(kind).and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let new = now.iter().filter(|(key, _)| !before.iter().any(|b| b == key)).map(|(_, of)| of.clone()).collect();
    let keys: Vec<serde_json::Value> = now.iter().map(|(key, _)| key.as_str().into()).collect();
    if keys != before {
        told.insert(kind.into(), keys.into());
        let _ = fs::create_dir_all(dir).and_then(|_| fs::write(&file, serde_json::Value::Object(told).to_string()));
    }
    new
}

/// Tells the user by a notification of the system's what is new of `kind` (see untold), all of it in one.
fn notify_new(app: &AppHandle, kind: &str, now: Vec<(String, String)>) {
    let Ok(dir) = app.path().app_config_dir() else {
        return;
    };
    let new = untold(&dir, kind, &now);
    if !new.is_empty() {
        let _ = app.notification().builder().title("GitFolio").body(notice_words(&lang(), kind, &new.join(", "))).show();
    }
}

/// A notification's words, in gitfolio's language: what is new of `kind`, `of` naming it.
fn notice_words(lang: &str, kind: &str, of: &str) -> String {
    match (kind, lang) {
        ("repositories", "ko") => format!("새 저장소를 찾았습니다: {of}. GitFolio에서 추가하거나 무시할 수 있습니다."),
        ("repositories", "ja") => format!("新しいリポジトリが見つかりました: {of}。GitFolioで追加するか無視できます。"),
        ("repositories", _) => format!("New repositories found: {of}. Add or ignore them in GitFolio."),
        ("sync", "ko") => format!("동기화에 실패했습니다: {of}"),
        ("sync", "ja") => format!("同期に失敗しました: {of}"),
        ("sync", _) => format!("A sync failed: {of}"),
        ("waiting", "ko") => format!("{of}(으)로 한 커밋이 아직 보내지지 않았습니다. GitFolio에서 확인해 주세요."),
        ("waiting", "ja") => format!("{of} のコミットはまだ送信されていません。GitFolioで確認してください。"),
        ("waiting", _) => format!("Commits by {of} are not sent yet: see GitFolio."),
        (_, "ko") => format!("개발자 타입이 {of}(으)로 바뀌었습니다."),
        (_, "ja") => format!("開発者タイプが{of}になりました。"),
        _ => format!("Your developer type is now {of}."),
    }
}

/// The developer type last shown to the user, kept in the app's config folder; LAST_TYPE is the one gitfolio stats
/// said last.
const SEEN_TYPE: &str = "seen-type";
static LAST_TYPE: Mutex<Option<String>> = Mutex::new(None);

/// gitfolio stats said the developer type: new to the user when it is not the one last shown. The GitFolio window
/// shows it as it asks (Profile); the tray window may ask hidden (once a day), so its type is seen once it was open
/// (seen_type). The first one ever is not new.
fn note_type(app: &AppHandle, stats: &str, shown: bool) {
    let now = serde_json::from_str::<serde_json::Value>(stats).ok().and_then(|s| s["type"]["devTypeTitle"].as_str().map(String::from));
    let (Some(now), Ok(dir)) = (now, app.path().app_config_dir()) else {
        return;
    };
    *LAST_TYPE.lock().unwrap() = Some(now.clone());
    match fs::read_to_string(dir.join(SEEN_TYPE)) {
        Ok(seen) if seen != now && !shown => {
            attend(app, "type", true);
            // Told by a notification too, unless the tray window shows it now.
            if !app.get_webview_window("main").is_some_and(|w| w.is_visible().unwrap_or(false)) {
                notify_new(app, "type", vec![(now.clone(), now)]);
            }
        }
        Ok(seen) if seen == now => {
            attend(app, "type", false);
            notify_new(app, "type", vec![]);
        }
        _ => seen_type(app),
    }
}

/// The developer type gitfolio said last is the one shown to the user.
fn seen_type(app: &AppHandle) {
    let (Some(now), Ok(dir)) = (LAST_TYPE.lock().unwrap().clone(), app.path().app_config_dir()) else {
        return;
    };
    if fs::create_dir_all(&dir).and_then(|_| fs::write(dir.join(SEEN_TYPE), now)).is_ok() {
        attend(app, "type", false);
    }
}

/// Makes the tray icon the user's developer type's picture, as the window drew it, and keeps it.
#[tauri::command]
fn set_tray_icon(app: AppHandle, rgba: Vec<u8>, width: u32, height: u32) -> Result<(), String> {
    if rgba.len() != (width * height * 4) as usize {
        return Err("not a picture of that size".into());
    }
    let file = app.path().app_config_dir().map_err(|e| e.to_string())?.join(TRAY_ICON);
    let kept = [&width.to_le_bytes()[..], &height.to_le_bytes(), &rgba].concat();
    fs::create_dir_all(file.parent().unwrap_or(&file)).and_then(|_| fs::write(&file, kept)).map_err(|e| e.to_string())?;
    *TRAY_PICTURE.lock().unwrap() = Some((rgba, width, height));
    show_tray_icon(&app).map_err(|e| e.to_string())
}

/// The app's language as set in General ("" follows the device).
#[tauri::command]
fn language() -> String {
    LANG.lock().unwrap().clone()
}

/// Sets the app's language (General; "" follows the device): kept in the app's config folder, given to
/// every gitfolio run from now on, the tray menu remade in it and the windows told to redraw.
#[tauri::command]
fn set_language(app: AppHandle, lang: String) -> Result<(), String> {
    if !["", "ko", "en", "ja"].contains(&lang.as_str()) {
        return Err(format!("not a language of GitFolio: {lang}"));
    }
    let file = app.path().app_config_dir().map_err(|e| e.to_string())?.join("language");
    if lang.is_empty() {
        let _ = fs::remove_file(&file);
    } else {
        fs::create_dir_all(file.parent().unwrap_or(&file)).and_then(|_| fs::write(&file, &lang)).map_err(|e| e.to_string())?;
    }
    *LANG.lock().unwrap() = lang;
    if let Some(tray) = app.tray_by_id("tray") {
        tray.set_menu(Some(tray_menu(&app).map_err(|e| e.to_string())?)).map_err(|e| e.to_string())?;
    }
    app.emit("language", ()).map_err(|e| e.to_string())
}

/// Whether the app starts with the computer (General).
#[tauri::command]
fn autostart(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
    let launch = app.autolaunch();
    if on { launch.enable() } else { launch.disable() }.map_err(|e| e.to_string())
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

fn show(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.move_window_constrained(NEAR_TRAY); // fails on Linux (no tray position): the window opens where it was
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// The window `label` of tauri.conf.json.
fn window_config(app: &AppHandle, label: &str) -> WindowConfig {
    app.config().app.windows.iter().find(|w| w.label == label).cloned().expect("a window of tauri.conf.json")
}

/// Glass on macOS like its menu bar menus: Liquid Glass on macOS 26+, the popover material before.
/// Elsewhere windows stay opaque, as there is no glass to show.
fn glass<'a, R: Runtime, M: Manager<R>>(win: WebviewWindowBuilder<'a, R, M>) -> WebviewWindowBuilder<'a, R, M> {
    #[cfg(target_os = "macos")]
    let win = {
        use tauri::window::{Effect, EffectsBuilder};
        win.transparent(true)
            .effects(EffectsBuilder::new().effects([Effect::LiquidGlassRegular, Effect::Popover]).radius(16.0).build())
    };
    win
}

/// Opens the GitFolio window at a section of manage.html, or brings it forward there. On macOS the app
/// has a Dock icon while it is open, as a window to work in, and none otherwise: it runs in the menu bar. It is an ordinary opaque window, no glass:
/// a window to read and fill in.
fn open_manage(app: &AppHandle, section: &str) -> tauri::Result<()> {
    let section = if section.chars().all(|c| c.is_ascii_alphanumeric()) { section } else { "overview" };
    if let Some(win) = app.get_webview_window("manage") {
        #[cfg(target_os = "macos")]
        app.set_dock_visibility(true)?;
        app.emit_to("manage", "section", section)?;
        win.unminimize()?;
        win.show()?;
        return win.set_focus();
    }
    // The Dock icon alone, not the app's kind: switching the activation policy back and forth left a Dock
    // icon behind, "running in background", once the window was closed.
    #[cfg(target_os = "macos")]
    app.set_dock_visibility(true)?;
    let win = WebviewWindowBuilder::from_config(app, &window_config(app, "manage"))?
        .initialization_script(format!("window.initialSection = {section:?};"));
    win.build()?.set_focus()
}

#[tauri::command]
fn open(app: AppHandle, section: String) -> Result<(), String> {
    open_manage(&app, &section).map_err(|e| e.to_string())
}

/// The section the GitFolio window opens on by itself at the start, from what `gitfolio status` answered: the
/// setup until GitFolio is set up, none once it is. A status that fails is no reason to set up again: an app
/// update that needs a newer GitFolio CLI than the one installed on its own (cliTooOld) fails it, for a user set
/// up long ago. The overview then says what is wrong, with the button that solves it.
fn startup_section(status: Result<String, String>) -> Option<&'static str> {
    match status.map(|s| serde_json::from_str::<serde_json::Value>(&s).map(|v| v["setUp"] == true)) {
        Ok(Ok(true)) => None,
        Ok(Ok(false)) => Some("setup"),
        _ => Some("overview"),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_positioner::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // A Launch Agent on macOS: a file in ~/Library/LaunchAgents, nothing asked of the system's login items.
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            // The language set in General, kept in the app's config folder: first, as every gitfolio run takes it.
            *LANG.lock().unwrap() = fs::read_to_string(app.path().app_config_dir()?.join("language")).unwrap_or_default();

            // A menu bar app: no Dock icon.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            // The link installed in the setup (install_cli) is mended when the app moved: link replaces
            // only a link to nothing or to another copy of the app's. Errors are let go: a scan or the
            // daily sync still collects what the hooks miss meanwhile.
            #[cfg(unix)]
            if let (true, Ok((cli, true)), Some(at)) = (may_link(), cli(), link_path()) {
                if fs::symlink_metadata(&at).is_ok() {
                    let _ = link(&cli, &at);
                }
            }

            glass(WebviewWindowBuilder::from_config(app, &window_config(app.handle(), "main"))?).build()?;

            // Starting with the computer is on unless the user turns it off: turned on once, the first time
            // the app runs (a mark in its own config folder says it was), then as the user sets it (General).
            let mark = app.path().app_config_dir()?.join("autostart-set");
            if !mark.exists() {
                let _ = app.autolaunch().enable();
                let _ = fs::create_dir_all(mark.parent().unwrap_or(&mark)).and_then(|_| fs::write(&mark, ""));
            }

            // Until GitFolio is set up (and the first time), its setup opens by itself, as an installer
            // would: installing GitFolio goes on there (startup_section). Off the main thread, as it asks
            // gitfolio first.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let status = cli().and_then(|(cli, _)| run_cli(&cli, &["status"], None));
                if let Ok(status) = &status {
                    note_status(&handle, status);
                }
                if let Some(section) = startup_section(status) {
                    let _ = open_manage(&handle, section);
                }
            });

            // A newer GitFolio, looked for at the start and then once a day; not by a development build.
            if !cfg!(debug_assertions) {
                let handle = app.handle().clone();
                std::thread::spawn(move || loop {
                    offer_update(&handle);
                    std::thread::sleep(std::time::Duration::from_secs(24 * 60 * 60));
                });
            }

            TrayIconBuilder::with_id("tray")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("GitFolio")
                .menu(&tray_menu(app)?)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        let _ = open_manage(app, "overview");
                    }
                    "uninstall" => {
                        let _ = open_manage(app, "about");
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    tauri_plugin_positioner::on_tray_event(tray.app_handle(), &event);
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show(tray.app_handle());
                    }
                })
                .build(app)?;

            // The developer type's picture kept from before, rather than the app's icon, until the window draws it anew;
            // with the dot if the status read meanwhile has something to look at.
            if let Ok(kept) = fs::read(app.path().app_config_dir()?.join(TRAY_ICON)) {
                if kept.len() > 8 {
                    let size = |at: usize| u32::from_le_bytes(kept[at..at + 4].try_into().unwrap());
                    let (width, height) = (size(0), size(4));
                    if kept.len() == 8 + (width * height * 4) as usize {
                        *TRAY_PICTURE.lock().unwrap() = Some((kept[8..].to_vec(), width, height));
                    }
                }
            }
            show_tray_icon(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Like a menu bar menu: clicking elsewhere closes the tray window.
            WindowEvent::Focused(false) if window.label() == "main" => {
                let _ = window.hide();
                // The developer type it showed was seen (note_type).
                if ATTENTION.lock().unwrap().contains("type") {
                    seen_type(window.app_handle());
                }
            }
            // Closing the GitFolio window hides it, as the tray and gitfolio go on (Quit, in the tray, ends the
            // app): opened again, it is there at once. Out of the Dock again meanwhile, a menu bar app.
            WindowEvent::CloseRequested { api, .. } if window.label() == "manage" => {
                api.prevent_close();
                let _ = window.hide();
                #[cfg(target_os = "macos")]
                let _ = window.app_handle().set_dock_visibility(false);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![gitfolio, cli_status, install_cli, update_cli, app_update, update_app, open_url, pick_folder, export, save_portfolio, cancel_github, open, language, set_language, autostart, set_autostart, set_tray_icon, attention, uninstall, quit])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    // A gitfolio that prints what is given, as `version --json` would.
    fn fake(dir: &Path, out: &str) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let p = dir.join(CLI_NAME);
        fs::write(&p, format!("#!/bin/sh\necho '{out}'\n")).unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[test]
    fn versions() {
        assert!(["1.0.0", "1.0.1-dev", "1.2.0", "2.0.0", "dev"].iter().all(|v| new_enough(v)));
        assert!(!["0.10.0", "0.9.1", "0.8.1", "0.0.1"].iter().any(|v| new_enough(v)));
    }

    #[test]
    fn dots_what_there_is_to_look_at() {
        let w = 44;
        let mut rgba = vec![0u8; w * w * 4];
        dot(&mut rgba, w as u32, w as u32);
        let px = |x: usize, y: usize| rgba[(y * w + x) * 4..][..4].to_vec();
        assert_eq!(px(w - 6, 6), [0xff, 0x3b, 0x30, 0xff]); // top right
        assert!([px(w / 2, w / 2), px(0, 0), px(w - 1, w - 1), px(0, w - 1)].iter().all(|p| p == &[0, 0, 0, 0])); // the picture

        let of = |s: &str| status_notices(s).map(|n| n.map(|(kind, now)| (kind, now.into_iter().map(|(_, of)| of).collect::<Vec<_>>())));
        let none = Some([("repositories", vec![]), ("sync", vec![]), ("waiting", vec![])]);
        assert_eq!(of(r#"{"newRepositories":[],"lastSyncError":"","waiting":[{"email":"x@acme.io","verifyBy":"none"}]}"#), none);
        assert_eq!(of(r#"{"setUp":false}"#), none);
        assert_eq!(of("not json"), None); // no status: nothing said of it, nor told as gone
        let s = r#"{"newRepositories":[{"path":"/c/app","name":"app"},{"path":"/c/web","name":"web"}],"lastSyncError":"aline.team is out of reach",
            "waiting":[{"email":"me@acme.io","verifyBy":"code"},{"email":"me@acme.io","verifyBy":"code"},{"email":"gh@acme.io","verifyBy":"GITHUB"}]}"#;
        assert_eq!(of(s), Some([("repositories", vec!["app".into(), "web".into()]), ("sync", vec!["aline.team is out of reach".into()]),
            ("waiting", vec!["gh@acme.io".into(), "me@acme.io".into()])]));
    }

    #[test]
    fn tells_each_thing_once() {
        let dir = std::env::temp_dir().join(format!("gitfolio-told-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let things = |keys: &[&str]| keys.iter().map(|k| (k.to_string(), format!("{k}!"))).collect::<Vec<_>>();
        assert_eq!(untold(&dir, "repositories", &things(&["/c/app", "/c/web"])), ["/c/app!", "/c/web!"]);
        assert!(untold(&dir, "repositories", &things(&["/c/app", "/c/web"])).is_empty()); // told, also after a restart
        assert_eq!(untold(&dir, "sync", &things(&["offline"])), ["offline!"]); // kinds apart
        assert_eq!(untold(&dir, "repositories", &things(&["/c/web", "/c/lib"])), ["/c/lib!"]); // /c/app gone
        assert_eq!(untold(&dir, "repositories", &things(&["/c/app"])), ["/c/app!"]); // back again: told again
        assert!(untold(&dir, "sync", &things(&["offline"])).is_empty());
        assert_eq!(notice_words("ko", "type", "BUILDER"), "개발자 타입이 BUILDER(으)로 바뀌었습니다.");
        fs::remove_dir_all(&dir).unwrap();
    }

    // The setup opens by itself only for one not set up: never again for a user set up long ago whose status fails,
    // as an app update that needs a newer GitFolio CLI than the one installed on its own makes it.
    #[test]
    fn opens_the_setup_only_until_set_up() {
        assert_eq!(startup_section(Ok(r#"{"setUp":true}"#.into())), None);
        assert_eq!(startup_section(Ok(r#"{"setUp":false}"#.into())), Some("setup"));
        assert_eq!(startup_section(Err(r#"{"error":{"code":"cliTooOld"}}"#.into())), Some("overview"));
        assert_eq!(startup_section(Ok("not JSON".into())), Some("overview"));
    }

    #[test]
    fn allows_only_what_windows_need() {
        let args = |s: &str| s.split(' ').map(String::from).collect::<Vec<_>>();
        assert!(["status", "work", "work --from 2026", "portfolio", "init --policy", "login --email a@b.c", "login --github --signup", "email github", "ignore /c/app"].iter().all(|a| allowed(&args(a))));
        // no file written where a page says, no hook or MCP run, no update or uninstall behind the app's back
        assert!(!["portfolio /tmp/x.md", "portfolio --from x.md", "hook pre-push", "mcp", "update", "uninstall", "init", "login"].iter().any(|a| allowed(&args(a))));
    }

    // A gitfolio waiting at GitHub is ended by cancel_github, and its run then answers at once.
    #[cfg(unix)]
    #[test]
    fn cancels_the_wait_at_github() {
        let tmp = std::env::temp_dir().join(format!("gitfolio-gui-github-{}", std::process::id()));
        fs::create_dir_all(&tmp).unwrap();
        let cli = tmp.join(CLI_NAME);
        fs::write(&cli, "#!/bin/sh\nexec sleep 60\n").unwrap();
        fs::set_permissions(&cli, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let started = std::time::Instant::now();
        let run = std::thread::spawn(move || run_cli(&cli, &["login", "--github"], None));
        while AT_GITHUB.lock().unwrap().is_none() {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        cancel_github();
        assert!(run.join().unwrap().is_err());
        assert!(started.elapsed().as_secs() < 30 && AT_GITHUB.lock().unwrap().is_none());
        fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn finds_links_and_unlinks() {
        let tmp = std::env::temp_dir().join(format!("gitfolio-gui-test-{}", std::process::id()));
        let own = fake(&tmp.join("app"), r#"{"version":"dev","bundled":true}"#);
        let (brew, local) = (tmp.join("brew"), tmp.join("local"));
        let dirs = [brew.clone(), local.clone()];
        let at = local.join(CLI_NAME);

        // None installed: the bundled one, linked where hooks look and found there after.
        assert_eq!(find_cli(&own, &dirs).unwrap(), (own.clone(), true));
        link(&own, &at).unwrap();
        assert!(same(&at, &own));
        assert_eq!(find_cli(&own, &dirs).unwrap(), (own.clone(), true));
        unlink(&own, &at).unwrap();
        assert!(fs::symlink_metadata(&at).is_err());

        // A link to nothing (the app moved) or to another copy of the app's is replaced.
        symlink(tmp.join("gone/gitfolio"), &at).unwrap();
        link(&own, &at).unwrap();
        assert!(same(&at, &own));
        fs::remove_file(&at).unwrap();
        let other = fake(&tmp.join("other"), r#"{"version":"dev","bundled":true}"#);
        symlink(&other, &at).unwrap();
        assert_eq!(find_cli(&own, &dirs).unwrap(), (own.clone(), true));
        link(&own, &at).unwrap();
        assert!(same(&at, &own));
        fs::remove_file(&at).unwrap();

        // One installed on its own is never linked over or unlinked, and is used when new enough.
        let mine = fake(&local, r#"{"version":"1.0.0","bundled":false}"#);
        link(&own, &at).unwrap();
        unlink(&own, &at).unwrap();
        assert!(!fs::symlink_metadata(&at).unwrap().file_type().is_symlink());
        assert_eq!(find_cli(&own, &dirs).unwrap(), (mine.clone(), false));

        // First found wins, as in the hooks: an old one there must be updated, not passed over.
        fake(&brew, r#"{"version":"0.9.1","bundled":false}"#);
        let err = find_cli(&own, &dirs).unwrap_err();
        assert!(err.contains("is 0.9.1") && err.contains("1.0.0 or newer"), "{err}");
        fake(&brew, "GitFolio 0.5.0");
        let err = find_cli(&own, &dirs).unwrap_err();
        assert!(err.contains("older than 0.6.0") && err.contains("1.0.0 or newer"), "{err}");

        fs::remove_dir_all(&tmp).unwrap();
    }
}
