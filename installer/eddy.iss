#ifndef MyAppVersion
  #define MyAppVersion "0.8.0-beta.1"
#endif

[Setup]
AppId={{D9C64E2B-8B7F-4D5A-9C3E-7A4F2B1E8C01}
AppName=Eddy
AppVersion={#MyAppVersion}
AppVerName=Eddy {#MyAppVersion}
AppPublisher=Afonso B. Medeiros
AppPublisherURL=https://afonsobmedeiros.github.io/EddyEditor/
AppSupportURL=https://github.com/afonsobmedeiros/EddyEditor/issues
AppUpdatesURL=https://github.com/afonsobmedeiros/EddyEditor/releases
DefaultDirName={autopf}\Eddy
DisableDirPage=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\release
OutputBaseFilename=Eddy-Setup-{#MyAppVersion}
SetupIconFile=..\assets\eddy.ico
UninstallDisplayIcon={app}\assets\eddy.ico
UninstallDisplayName=Eddy {#MyAppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ChangesEnvironment=yes
ChangesAssociations=yes

[Languages]
Name: "portuguesebr"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
portuguesebr.PathGroupDesc=Linha de comando (CLI):
portuguesebr.AddToPathTask=Adicionar o comando "eddy" às variáveis de ambiente (PATH) (recomendado)
portuguesebr.ExplorerGroupDesc=Integração com o Windows Explorer:
portuguesebr.ContextMenuTask=Adicionar "Abrir com Eddy" no menu de contexto do Windows Explorer
portuguesebr.OpenWithEddy=Abrir com Eddy
portuguesebr.DefaultEditorTask=Registrar Eddy em "Abrir com" e "Aplicativos Padrão" do Windows (.txt, .md, .json, código...)
portuguesebr.ShortcutGroupDesc=Atalhos:
portuguesebr.DesktopShortcutTask=Criar atalho na Área de Trabalho (abre a Tela Inicial)
portuguesebr.FinishHint=Abra pelo atalho da Área de Trabalho (Tela Inicial), pelo menu de contexto do Explorer ou execute "eddy" / "eddy ." em qualquer terminal.
english.PathGroupDesc=Command Line (CLI):
english.AddToPathTask=Add "eddy" command to PATH environment variable (recommended)
english.ExplorerGroupDesc=Windows Explorer Integration:
english.ContextMenuTask=Add "Open with Eddy" to Windows Explorer context menu
english.OpenWithEddy=Open with Eddy
english.DefaultEditorTask=Register Eddy in Windows "Open with" & Default Apps (.txt, .md, .json, code...)
english.ShortcutGroupDesc=Shortcuts:
english.DesktopShortcutTask=Create a Desktop shortcut (opens Welcome Screen)
english.FinishHint=Launch from the Desktop shortcut (Welcome Screen), Windows Explorer context menu, or run "eddy" / "eddy ." in any terminal.

[Tasks]
Name: "addtopath"; Description: "{cm:AddToPathTask}"; GroupDescription: "{cm:PathGroupDesc}"; Flags: checkedonce
Name: "contextmenu"; Description: "{cm:ContextMenuTask}"; GroupDescription: "{cm:ExplorerGroupDesc}"; Flags: checkedonce
Name: "defaulteditor"; Description: "{cm:DefaultEditorTask}"; GroupDescription: "{cm:ExplorerGroupDesc}"; Flags: checkedonce
Name: "desktopicon"; Description: "{cm:DesktopShortcutTask}"; GroupDescription: "{cm:ShortcutGroupDesc}"; Flags: checkedonce

[Icons]
Name: "{autoprograms}\Eddy"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\bin\eddy-welcome.vbs"""; WorkingDir: "{%USERPROFILE}"; IconFilename: "{app}\assets\eddy.ico"; Comment: "Eddy — Lightweight code editor"
Name: "{autodesktop}\Eddy"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\bin\eddy-welcome.vbs"""; WorkingDir: "{%USERPROFILE}"; IconFilename: "{app}\assets\eddy.ico"; Comment: "Eddy — Lightweight code editor"; Tasks: desktopicon

[Registry]
; Explorer context menu: Files
Root: HKA; Subkey: "Software\Classes\*\shell\Eddy"; ValueType: string; ValueName: ""; ValueData: "{cm:OpenWithEddy}"; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\*\shell\Eddy"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\assets\eddy.ico"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\*\shell\Eddy\command"; ValueType: string; ValueName: ""; ValueData: """{sys}\wscript.exe"" ""{app}\bin\eddy-open.vbs"" ""%1"""; Tasks: contextmenu

; Explorer context menu: Folders
Root: HKA; Subkey: "Software\Classes\Directory\shell\Eddy"; ValueType: string; ValueName: ""; ValueData: "{cm:OpenWithEddy}"; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\Directory\shell\Eddy"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\assets\eddy.ico"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\Directory\shell\Eddy\command"; ValueType: string; ValueName: ""; ValueData: """{sys}\wscript.exe"" ""{app}\bin\eddy-open.vbs"" ""%V"""; Tasks: contextmenu

; Explorer context menu: Folder Background
Root: HKA; Subkey: "Software\Classes\Directory\Background\shell\Eddy"; ValueType: string; ValueName: ""; ValueData: "{cm:OpenWithEddy}"; Tasks: contextmenu; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\Directory\Background\shell\Eddy"; ValueType: string; ValueName: "Icon"; ValueData: "{app}\assets\eddy.ico"; Tasks: contextmenu
Root: HKA; Subkey: "Software\Classes\Directory\Background\shell\Eddy\command"; ValueType: string; ValueName: ""; ValueData: """{sys}\wscript.exe"" ""{app}\bin\eddy-open.vbs"" ""%V"""; Tasks: contextmenu

; Windows Default Apps & "Open with" Registration (Capabilities + ProgID)
Root: HKA; Subkey: "Software\Classes\Eddy.File"; ValueType: string; ValueName: ""; ValueData: "Eddy Text/Code File"; Tasks: defaulteditor; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\Eddy.File\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\assets\eddy.ico,0"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Classes\Eddy.File\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{sys}\wscript.exe"" ""{app}\bin\eddy-open.vbs"" ""%1"""; Tasks: defaulteditor

Root: HKA; Subkey: "Software\Eddy\Capabilities"; ValueType: string; ValueName: "ApplicationName"; ValueData: "Eddy"; Tasks: defaulteditor; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Eddy\Capabilities"; ValueType: string; ValueName: "ApplicationDescription"; ValueData: "Lightweight, customizable, reading-focused code & text editor"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".txt"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".md"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".json"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".yaml"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".yml"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".xml"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".log"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".ini"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".env"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".csv"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".ts"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".tsx"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".js"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".jsx"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".py"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".cs"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".html"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".css"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".sql"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".http"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".rest"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".sh"; ValueData: "Eddy.File"; Tasks: defaulteditor
Root: HKA; Subkey: "Software\Eddy\Capabilities\FileAssociations"; ValueType: string; ValueName: ".ps1"; ValueData: "Eddy.File"; Tasks: defaulteditor

Root: HKA; Subkey: "Software\RegisteredApplications"; ValueType: string; ValueName: "Eddy"; ValueData: "Software\Eddy\Capabilities"; Tasks: defaulteditor; Flags: uninsdeletevalue

[Files]
Source: "..\build-stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Code]
const
  UserEnvKey = 'Environment';
  SystemEnvKey = 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment';

procedure GetEnvTarget(var RootKey: Integer; var SubKey: string);
begin
  if IsAdminInstallMode then
  begin
    RootKey := HKLM;
    SubKey := SystemEnvKey;
  end
  else
  begin
    RootKey := HKCU;
    SubKey := UserEnvKey;
  end;
end;

function NormalizePathPart(const S: string): string;
var
  R: string;
begin
  R := Trim(S);
  while (Length(R) > 1) and (R[Length(R)] = '\') do
    Delete(R, Length(R), 1);
  Result := Lowercase(R);
end;

procedure AddDirToPath(const DirToAdd: string);
var
  RootKey: Integer;
  SubKey, OrigPath, Entry, NormTarget, Rest: string;
  P: Integer;
  AlreadyExists: Boolean;
begin
  GetEnvTarget(RootKey, SubKey);
  if not RegQueryStringValue(RootKey, SubKey, 'Path', OrigPath) then
    OrigPath := '';

  NormTarget := NormalizePathPart(DirToAdd);
  AlreadyExists := False;
  Rest := OrigPath;

  while Rest <> '' do
  begin
    P := Pos(';', Rest);
    if P > 0 then
    begin
      Entry := Copy(Rest, 1, P - 1);
      Delete(Rest, 1, P);
    end
    else
    begin
      Entry := Rest;
      Rest := '';
    end;

    if NormalizePathPart(Entry) = NormTarget then
    begin
      AlreadyExists := True;
      Break;
    end;
  end;

  if not AlreadyExists then
  begin
    if (OrigPath <> '') and (OrigPath[Length(OrigPath)] <> ';') then
      OrigPath := OrigPath + ';';
    OrigPath := OrigPath + DirToAdd;
    RegWriteExpandStringValue(RootKey, SubKey, 'Path', OrigPath);
  end;
end;

procedure RemoveDirFromPath(const DirToRemove: string);
var
  RootKey: Integer;
  SubKey, OrigPath, NewPath, Entry, NormTarget, Rest: string;
  P: Integer;
begin
  GetEnvTarget(RootKey, SubKey);
  if not RegQueryStringValue(RootKey, SubKey, 'Path', OrigPath) then
    Exit;

  NormTarget := NormalizePathPart(DirToRemove);
  NewPath := '';
  Rest := OrigPath;

  while Rest <> '' do
  begin
    P := Pos(';', Rest);
    if P > 0 then
    begin
      Entry := Copy(Rest, 1, P - 1);
      Delete(Rest, 1, P);
    end
    else
    begin
      Entry := Rest;
      Rest := '';
    end;

    if (Trim(Entry) <> '') and (NormalizePathPart(Entry) <> NormTarget) then
    begin
      if NewPath <> '' then
        NewPath := NewPath + ';';
      NewPath := NewPath + Entry;
    end;
  end;

  RegWriteExpandStringValue(RootKey, SubKey, 'Path', NewPath);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and WizardIsTaskSelected('addtopath') then
  begin
    AddDirToPath(ExpandConstant('{app}\bin'));
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    RemoveDirFromPath(ExpandConstant('{app}\bin'));
  end;
end;

procedure InitializeWizard();
begin
  WizardForm.FinishedLabel.Caption :=
    WizardForm.FinishedLabel.Caption + #13#10 + #13#10 + CustomMessage('FinishHint');
end;
