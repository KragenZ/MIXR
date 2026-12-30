; MIXR Standalone Windows Installer (downloads published mixr.js from GitHub)
; Compile with Inno Setup 6 (ISCC.exe mixr.iss)

#define MyAppName "MIXR"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "KragenZ"
#define MyAppURL "https://github.com/KragenZ/MIXR"

[Setup]
AppId={{8F6C2B91-4E3A-4D79-9B81-7F2B4E10C5A2}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={localappdata}\MIXR
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=.
OutputBaseFilename=MIXR-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#MyAppName} (Spicetify Extension)

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "mixr-setup.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\mixr-setup.ps1"" -Mode Install"; StatusMsg: "Installing MIXR from GitHub and applying Spicetify..."; Flags: waituntilterminated

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\mixr-setup.ps1"" -Mode Uninstall"; RunOnceId: "UninstallMIXR"; Flags: waituntilterminated
