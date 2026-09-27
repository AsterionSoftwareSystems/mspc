; t-915 (A of t-914) — the Windows Defender Firewall rule for LAN Teams, added at install time
; (our own addition: per Ryan's t-917 research LocalSend's installer adds NO firewall rule):
; inbound UDP (discovery announces) and TCP (the pairing gateway) on 53318,
; Private + Domain profiles only, scoped to the installed exe. electron-builder includes this file
; through `nsis.include` in electron-builder.yml; the portable target never runs it.
;
; Three names here are pinned against their runtime twins by test/t915-firewall-rule.test.cjs:
; the rule name (FIREWALL_RULE_NAME in src/main/teamlink/firewall.ts — the app re-adds a missing
; rule under that name, and a rename on one side only would leave a rule the uninstaller never
; deletes), the port (DEFAULT_PORT in src/main/teamlink/discovery.ts) and the profiles.
;
; netsh needs administrator rights. A per-machine install is elevated and adds the rule here; a
; per-user install ("only for me") is not, netsh exits non-zero, and the install goes on — the app
; checks the rule every time Teams starts on Windows and offers ONE elevated repair with an
; explanation (src/main/teamlink/firewall.ts). Nothing here may fail the install. Unmeasured, for
; Windows QA: a per-user UNinstall is not elevated either, so it may not remove a rule that the
; app's elevated repair created (Ryan, t-915).
;
; Delete before add: an upgrade runs the old uninstaller first, but a reinstall over a copy whose
; uninstaller never ran must not stack a second pair of rules.

!macro mspcFirewallDelete
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="Michael Scott Paper Company (Teams)"'
  Pop $0
!macroend

!macro customInstall
  !insertmacro mspcFirewallDelete
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="Michael Scott Paper Company (Teams)" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=UDP localport=53318 profile=private,domain'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="Michael Scott Paper Company (Teams)" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=TCP localport=53318 profile=private,domain'
  Pop $0
!macroend

!macro customUnInstall
  !insertmacro mspcFirewallDelete
!macroend
