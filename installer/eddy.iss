#ifndef MyAppVersion
  #define MyAppVersion "0.2.0-beta.1"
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
DefaultDirName={localappdata}\Programs\Eddy
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\release
OutputBaseFilename=Eddy-{#MyAppVersion}-Setup
SetupIconFile=..\assets\eddy.ico
UninstallDisplayIcon={app}\assets\eddy.ico
UninstallDisplayName=Eddy {#MyAppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ChangesEnvironment=yes

[Languages]
Name: "portuguesebr"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
portuguesebr.PathGroupDesc=Linha de comando (CLI):
portuguesebr.AddToPathTask=Adicionar o comando "eddy" ao PATH do usuário (recomendado)
portuguesebr.FinishHint=Abra um novo terminal e execute "eddy ." em qualquer projeto (modo app por padrão) ou "eddy . mode=browser".
english.PathGroupDesc=Command Line (CLI):
english.AddToPathTask=Add "eddy" command to user PATH (recommended)
english.FinishHint=Open a new terminal and run "eddy ." in any project (app mode by default) or "eddy . mode=browser".

[Tasks]
; Sem atalho na Area de Trabalho por definicao do projeto
Name: "addtopath"; Description: "{cm:AddToPathTask}"; GroupDescription: "{cm:PathGroupDesc}"; Flags: checkedonce

[Files]
Source: "..\build-stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Code]
const
  EnvKey = 'Environment';

function NormalizePathPart(const S: string): string;
var
  R: string;
begin
  R := Trim(S);
  while (Length(R) > 1) and (R[Length(R)] = '\') do
    Delete(R, Length(R), 1);
  Result := Lowercase(R);
end;

procedure AddDirToUserPath(const DirToAdd: string);
var
  OrigPath, Entry, NormTarget, Rest: string;
  P: Integer;
  AlreadyExists: Boolean;
begin
  if not RegQueryStringValue(HKCU, EnvKey, 'Path', OrigPath) then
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
    RegWriteExpandStringValue(HKCU, EnvKey, 'Path', OrigPath);
  end;
end;

procedure RemoveDirFromUserPath(const DirToRemove: string);
var
  OrigPath, NewPath, Entry, NormTarget, Rest: string;
  P: Integer;
begin
  if not RegQueryStringValue(HKCU, EnvKey, 'Path', OrigPath) then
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

  RegWriteExpandStringValue(HKCU, EnvKey, 'Path', NewPath);
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and WizardIsTaskSelected('addtopath') then
  begin
    AddDirToUserPath(ExpandConstant('{app}\bin'));
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usPostUninstall then
  begin
    RemoveDirFromUserPath(ExpandConstant('{app}\bin'));
  end;
end;

procedure InitializeWizard();
begin
  WizardForm.FinishedLabel.Caption :=
    WizardForm.FinishedLabel.Caption + #13#10 + #13#10 + CustomMessage('FinishHint');
end;
