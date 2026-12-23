@echo off
rem Run by nssm (AppDirectory = backend/) on every service start,
rem the same command that runs inside the Docker container on every start: creates/
rem syncs the SQLite tables if missing (idempotent, no-op if the
rem database is already up to date). Without this step the service starts but
rem immediately crashes with "table AdminUser does not exist".
rem The tray app runs as a normal user and can't read the data folder, so the
rem setup token goes in a folder of its own (see LockDownDataFolder in
rem installer.iss, SetupTokenPath in MainForm.cs).
set "SETUP_TOKEN_DIR=%ProgramData%\RackTemp\setup"
"..\node\node.exe" "node_modules\prisma\build\index.js" db push
"..\node\node.exe" "dist\index.js"
