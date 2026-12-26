; RackTemp for Windows — installer.
; Ships a portable Node.js runtime + the built app + the service exe, installs
; RackTemp as a Windows Service (LocalSystem, auto-start), and keeps its
; SQLite database in %ProgramData%\RackTemp\data so it survives reinstalls
; and version upgrades untouched.
;
; Build the "app" staging folder first with scripts\build-installer-windows.ps1
; (which also invokes this script, passing /DMyAppVersion=<backend/package.json
; version> so this installer always matches the Docker image built from the
; same commit) — do not run ISCC directly on a fresh checkout, dist-windows\app
; won't exist yet.

#define MyAppName "RackTemp"
#ifndef MyAppVersion
  #define MyAppVersion "0.0.0-dev"
  #define MyAppFileVersion "0.0.0"
#else
  #define MyAppFileVersion MyAppVersion
#endif
#define MyAppPublisher "HexLions"
#define MyAppURL "https://github.com/HexLions/RackTemp"
#define MyAppExeDesc "RackTemp rack temperature monitor"
#define StagedApp "..\dist-windows\app"

[Setup]
AppId={{F7234BBD-B233-4500-B49E-1717C7498F77}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
; The exe's own version resource (Properties → Details). Without it Inno
; writes 0.0.0.0, and code signing services check it against the release.
; Numbers only, hence the separate define for the "-dev" fallback above.
VersionInfoVersion={#MyAppFileVersion}
VersionInfoProductVersion={#MyAppFileVersion}
VersionInfoProductName={#MyAppName}
VersionInfoCompany={#MyAppPublisher}
VersionInfoDescription={#MyAppName} Setup
DefaultDirName={autopf}\RackTemp
DefaultGroupName=RackTemp
DisableProgramGroupPage=yes
OutputDir=..\dist-windows
OutputBaseFilename=RackTemp-Setup-{#MyAppVersion}
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=admin
; Log in %TEMP%\Setup Log *.txt, also without /LOG on the command line.
SetupLogging=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
SetupIconFile=racktemp.ico
UninstallDisplayIcon={app}\racktemp.ico

; English only, on purpose — the whole app UI is English-only, so a
; localized installer (which Inno auto-selects based on the OS UI language)
; would be inconsistent with everything after setup finishes.
[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "autostart"; Description: "Start RackTemp (window/tray) automatically when logging into Windows (can be changed anytime from the tray menu)"; GroupDescription: "Additional options:"

[Files]
Source: "{#StagedApp}\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion
; .env has to exist before [Run] starts the service, and ssPostInstall comes
; after [Run], so it's written here.
Source: "racktemp.ico"; DestDir: "{app}"; Flags: ignoreversion; AfterInstall: WriteEnvFileIfMissing

; Up to 1.0.9 the service ran through nssm, and the tray on another .NET version.
[InstallDelete]
Type: files; Name: "{app}\nssm.exe"
Type: files; Name: "{app}\backend\start-service.cmd"
Type: filesandordirs; Name: "{app}\tray"

; Permissions are set in LockDownDataFolder: the Permissions parameter can only
; add access, not take away what a folder inherits or already has.
[Dirs]
Name: "{commonappdata}\RackTemp\data"
Name: "{commonappdata}\RackTemp\setup"

[Icons]
Name: "{group}\RackTemp"; Filename: "{app}\tray\RackTempTray.exe"; IconFilename: "{app}\racktemp.ico"
Name: "{group}\Uninstall RackTemp"; Filename: "{uninstallexe}"; IconFilename: "{app}\racktemp.ico"

; Same HKCU\...\Run key that the tray menu (item "Start with Windows
; at login") reads and writes: install-time and runtime toggle stay
; always synchronized on the single source of truth.
[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "RackTemp"; ValueData: """{app}\tray\RackTempTray.exe"" --minimized"; Flags: uninsdeletevalue; Tasks: autostart

[Run]
; netsh adds a second identical rule on every upgrade unless the old one goes first.
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""RackTemp"""; Flags: runhidden
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""RackTemp"" dir=in action=allow protocol=TCP localport=7431"; Flags: runhidden
Filename: "{sys}\sc.exe"; Parameters: "start RackTemp"; Flags: runhidden; StatusMsg: "Starting the RackTemp service..."; BeforeInstall: RegisterService
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile '{tmp}\MicrosoftEdgeWebView2Setup.exe'; Start-Process -FilePath '{tmp}\MicrosoftEdgeWebView2Setup.exe' -ArgumentList '/silent /install' -Wait"""; StatusMsg: "Installing Microsoft Edge WebView2 (needed by the RackTemp window)..."; Flags: runhidden; Check: WebView2Missing
Filename: "{app}\tray\RackTempTray.exe"; Description: "Start RackTemp"; Flags: postinstall skipifsilent nowait

[UninstallRun]
; Same RunOnceId as the nssm entries of 1.0.9 and older, so these replace them.
Filename: "{sys}\net.exe"; Parameters: "stop RackTemp"; Flags: runhidden; RunOnceId: "StopRackTemp"
Filename: "{sys}\sc.exe"; Parameters: "delete RackTemp"; Flags: runhidden; RunOnceId: "RemoveRackTemp"
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""RackTemp"""; Flags: runhidden; RunOnceId: "RemoveFirewallRule"

; backend\.env is written dynamically during install (WriteEnvFileIfMissing
; below), so it's never in [Files] and Inno's uninstaller doesn't know about
; it on its own — without this it (and the now-non-empty backend\ folder)
; would be left behind under Program Files.
[UninstallDelete]
Type: files; Name: "{app}\backend\.env"
; Written at runtime when Prisma loads prisma.config.ts.
Type: filesandordirs; Name: "{app}\backend\node_modules\.cache"

[Code]
var
  DeleteDataOnUninstall: Boolean;
  ServiceStoppedBySetup: Boolean;
  PermissionsFailed: Boolean;
  LinksFound: String;
  ServiceFailed: Boolean;

// The tray window hides instead of closing when asked nicely (see
// OnFormClosing in MainForm.cs), so it has to be ended with /F. /T also ends
// its WebView2 child processes.
procedure CloseTray;
var
  ResultCode: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/F /T /IM RackTempTray.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

// True if "net stop" stopped a running service. False also covers "not
// installed" and "not running", which are both fine here.
function StopService(): Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\net.exe'), 'stop RackTemp', '', SW_HIDE, ewWaitUntilTerminated, ResultCode)
    and (ResultCode = 0);
end;

// Windows refuses write access to the exe of a running process, so being able
// to open it (nothing is written) means the process is really gone.
function IsFileFree(const FileName: String): Boolean;
var
  Stream: TFileStream;
begin
  Result := True;
  if not FileExists(FileName) then
    exit;
  try
    Stream := TFileStream.Create(FileName, $0012); // fmOpenReadWrite or fmShareExclusive
    Stream.Free;
  except
    Result := False;
  end;
end;

// The processes can outlive the service's "stopped" state for a moment.
function WaitForProgramFilesFree(): Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to 60 do
  begin
    if IsFileFree(ExpandConstant('{app}\nssm.exe')) and // 1.0.9 and older
       IsFileFree(ExpandConstant('{app}\service\RackTempService.exe')) and
       IsFileFree(ExpandConstant('{app}\node\node.exe')) and
       IsFileFree(ExpandConstant('{app}\tray\RackTempTray.exe')) then
    begin
      Result := True;
      exit;
    end;
    Sleep(500);
  end;
end;

// Installing over a running RackTemp can't replace the service, node.exe or the
// tray: stop them first. The [Run] section starts the service again.
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  CloseTray;
  if StopService() then
    ServiceStoppedBySetup := True;
  if not WaitForProgramFilesFree() then
    Result := 'RackTemp is still running and could not be stopped. Stop the "RackTemp" service, close RackTemp from its tray icon, then run this setup again.';
end;

// Setup was cancelled or failed after PrepareToInstall: don't leave the
// installed version stopped.
procedure DeinitializeSetup;
var
  ResultCode: Integer;
begin
  if ServiceStoppedBySetup then
    Exec(ExpandConstant('{sys}\net.exe'), 'start RackTemp', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

// Runs one of Windows' own tools. Its output ends up in the setup log.
function RunSystemTool(const Name, Params: String): Boolean;
var
  ResultCode: Integer;
begin
  try
    Result := ExecAndLogOutput(ExpandConstant('{sys}\') + Name, Params, '', SW_SHOWNORMAL, ewWaitUntilTerminated, ResultCode, nil)
      and (ResultCode = 0);
  except
    Log(GetExceptionMessage);
    Result := False;
  end;
  if not Result then
    Log(Name + ' failed (exit code ' + IntToStr(ResultCode) + '): ' + Params);
end;

function Icacls(const Params: String): Boolean;
begin
  Result := RunSystemTool('icacls.exe', Params);
end;

// Creates the service, or points an existing one to this version. It isn't
// deleted and created again: Windows refuses that while anything, such as an
// open Services window, still has it open.
procedure RegisterService;
var
  Key, Action: String;
begin
  Key := 'SYSTEM\CurrentControlSet\Services\RackTemp';
  if RegKeyExists(HKLM, Key) then
    Action := 'config'
  else
    Action := 'create';
  // Quotes inside the quotes: the path stored for the service needs its own.
  if not RunSystemTool('sc.exe', Action + ' RackTemp binPath= "\"' + ExpandConstant('{app}\service\RackTempService.exe') + '\"" start= auto DisplayName= "RackTemp"') then
    ServiceFailed := True;
  RunSystemTool('sc.exe', 'description RackTemp "RackTemp - rack temperature/humidity monitor (https://localhost:7431)"');
  // The service restarts the app by itself; this covers the service's own process.
  RunSystemTool('sc.exe', 'failure RackTemp reset= 86400 actions= restart/5000/restart/30000/restart/60000');
  // nssm's settings.
  RegDeleteKeyIncludingSubkeys(HKLM, Key + '\Parameters');
end;

function IsLink(const Path: String): Boolean;
var
  FindRec: TFindRec;
begin
  Result := False;
  if FindFirst(Path, FindRec) then
  try
    Result := FindRec.Attributes and FILE_ATTRIBUTE_REPARSE_POINT <> 0;
  finally
    FindClose(FindRec);
  end;
end;

// Gives one file or folder to the administrators and drops the permissions set
// on it, so that only the inherited ones are left. Never recursive: icacls /T
// follows links, even with /L. /L is for a Path that is a link itself.
function ResetPermissions(const Path: String): Boolean;
begin
  Result := Icacls('"' + Path + '" /setowner *S-1-5-32-544 /L /Q');
  if not Icacls('"' + Path + '" /reset /L /Q') then
    Result := False;
end;

// Everything inside Dir. Until 1.0.8 any user could put a link here, and
// following it would change permissions somewhere else on the disk: links are
// not entered, only listed for the message at the end.
function ResetContents(const Dir: String): Boolean;
var
  FindRec: TFindRec;
  Path: String;
begin
  Result := True;
  if FindFirst(Dir + '\*', FindRec) then
  try
    repeat
      if (FindRec.Name <> '.') and (FindRec.Name <> '..') then
      begin
        Path := Dir + '\' + FindRec.Name;
        if not ResetPermissions(Path) then
          Result := False;
        if FindRec.Attributes and FILE_ATTRIBUTE_REPARSE_POINT <> 0 then
          LinksFound := LinksFound + #13#10 + Path
        else if FindRec.Attributes and FILE_ATTRIBUTE_DIRECTORY <> 0 then
        begin
          if not ResetContents(Path) then
            Result := False;
        end;
      end;
    until not FindNext(FindRec);
  finally
    FindClose(FindRec);
  end;
end;

// Only the service (LocalSystem) and administrators may read the database,
// the keys, the backups and the log. Versions up to 1.0.8 gave every local user
// write access to the data folder, so this also cleans up existing installs.
// The top folder is closed first, and a failure doesn't stop the rest: what can
// be closed is closed. SIDs instead of names because Windows translates the
// names: S-1-5-18 = SYSTEM, S-1-5-32-544 = Administrators, S-1-5-32-545 = Users.
function LockDownDataFolder(): Boolean;
var
  Root: String;
begin
  Root := ExpandConstant('{commonappdata}\RackTemp');
  Result := False;
  if IsLink(Root) then
  begin
    Log(Root + ' is a link, permissions not changed.');
    exit;
  end;
  if not ForceDirectories(Root) then
    exit;
  Result := ResetPermissions(Root);
  if not Icacls('"' + Root + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F /L /Q') then
    Result := False;
  if not ResetContents(Root) then
    Result := False;
  if not ForceDirectories(Root + '\data') or not ForceDirectories(Root + '\setup') then
    Result := False;
  // The setup token only, for the tray app.
  if IsLink(Root + '\setup') or
     not Icacls('"' + Root + '\setup" /grant:r *S-1-5-32-545:(OI)(CI)RX /L /Q') then
    Result := False;
end;

// Standard Microsoft detection: the WebView2 (Evergreen) runtime writes its
// own version into one of these keys. If missing/empty/0.0.0.0, the
// component isn't installed and needs to be downloaded before the tray
// window can show anything.
function WebView2Missing(): Boolean;
var
  Version, ClientKey, ClientKeyWow: String;
begin
  ClientKey := 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  ClientKeyWow := 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Result := True;
  if RegQueryStringValue(HKLM, ClientKeyWow, 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0') then
    Result := False
  else if RegQueryStringValue(HKLM, ClientKey, 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0') then
    Result := False
  else if RegQueryStringValue(HKCU, ClientKey, 'pv', Version) and (Version <> '') and (Version <> '0.0.0.0') then
    Result := False;
end;

// No SESSION_SECRET: without one the backend generates its own and keeps it in
// the data folder (services/sessionSecret.ts). Files from older versions still
// have one and stay as they are, so nobody gets logged out, but only the
// service and administrators can read them.
procedure WriteEnvFileIfMissing;
var
  EnvPath: String;
  DataDir: String;
  Content: String;
begin
  EnvPath := ExpandConstant('{app}\backend\.env');
  if not FileExists(EnvPath) then
  begin
    DataDir := ExpandConstant('{commonappdata}\RackTemp\data');
    StringChangeEx(DataDir, '\', '/', True);
    Content := 'PORT=7431' + #13#10 +
      'DATABASE_URL=file:' + DataDir + '/db.sqlite' + #13#10 +
      'DEPLOY_TARGET=windows' + #13#10;
    SaveStringToFile(EnvPath, Content, False);
  end;
  if not Icacls('"' + EnvPath + '" /inheritance:r /grant:r *S-1-5-18:F *S-1-5-32-544:F /Q') then
    PermissionsFailed := True;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
  begin
    // Before any file is copied, while the service is stopped.
    if not LockDownDataFolder() then
      PermissionsFailed := True;
  end
  else if CurStep = ssPostInstall then
  begin
    // [Run] has already started the service again.
    ServiceStoppedBySetup := False;
    if PermissionsFailed then
      SuppressibleMsgBox('RackTemp is installed, but the permissions of its data could not be restricted: other users of this PC may be able to read ' + ExpandConstant('{commonappdata}') + '\RackTemp.',
        mbError, MB_OK, IDOK);
    if ServiceFailed then
      SuppressibleMsgBox('RackTemp is installed, but its Windows service could not be registered. Restart Windows and run this setup again.',
        mbError, MB_OK, IDOK);
    if LinksFound <> '' then
      SuppressibleMsgBox('These items in the RackTemp data folder are links to somewhere else. Their target was not touched. If you did not create them, delete them:' + #13#10 + LinksFound,
        mbInformation, MB_OK, IDOK);
  end;
end;

// Asked before Inno's own "Are you sure you want to completely remove..."
// question, so this only records the answer: the user can still cancel there.
// The data is deleted in CurUninstallStepChanged, once the program is gone.
function InitializeUninstall(): Boolean;
begin
  Result := True;
  DeleteDataOnUninstall := False;
  if SuppressibleMsgBox('Do you want to keep the data (readings, sensors, thresholds, login) in ' + ExpandConstant('{commonappdata}') + '\RackTemp\data ?' + #13#10 + #13#10 +
     'Yes = keep the data (recommended, useful if you reinstall later).' + #13#10 +
     'No = delete everything along with the program.',
     mbConfirmation, MB_YESNO, IDYES) = IDNO then
  begin
    DeleteDataOnUninstall := True;
  end;
end;

// The [Registry] entry for this key is gated by Tasks: autostart, so it's
// only tracked for automatic removal if that box was checked during THIS
// install. But the tray app / Settings -> Account toggle write the exact
// same HKCU key+value at any point after install, independent of that task
// — so without this, toggling autostart post-install and later uninstalling
// leaves a dangling Run entry pointing at a now-deleted exe. Same key+value
// name as MainForm.cs's AutostartRunKey/AutostartValueName; delete it
// unconditionally rather than trying to track every way it could get set.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    // Before any file is removed: a running tray keeps its whole folder in
    // use. [UninstallRun] then unregisters the service.
    CloseTray;
    StopService();
    WaitForProgramFilesFree();
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'RackTemp');
  end
  else if (CurUninstallStep = usPostUninstall) and DeleteDataOnUninstall then
  begin
    DelTree(ExpandConstant('{commonappdata}\RackTemp'), True, True, True);
    // The tray's WebView2 profile (see InitializeWebViewAsync in MainForm.cs).
    DelTree(ExpandConstant('{localappdata}\RackTemp'), True, True, True);
  end;
end;
