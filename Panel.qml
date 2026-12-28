import QtQuick
import QtQuick.Controls
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model

// Omaws: AWS CLI profiles from the bar.
//
// The bar shows the icon alone, with a badge when the bar's profile needs an
// SSO login. The panel follows the composition of Omarchy's agents panel and
// of Omascale: a hero with square buttons in its corner, then one block per
// profile (name, quick actions, then labelled lines for who it is, the
// account and the region).
//
// Keyboard: j/k or arrows move, Enter checks who a profile is, l SSO login,
// o console, s shell, c copy (then a digit or Enter), i details, p pin to the
// bar, a check all, / search, r reload, Esc closes.
Panel {
  id: omaws
  moduleName: "augustobr1to.omaws"
  ipcTarget: "augustobr1to.omaws"
  manageIpc: false

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  readonly property color foreground: bar ? bar.foreground : Commons.Color.foreground
  readonly property color urgent: bar ? bar.urgent : Commons.Color.urgent
  readonly property color accent: Commons.Color.accent
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family
  readonly property real labelColumnRatio: 0.3

  readonly property int sweepIndex: 0
  readonly property int logoutIndex: 1
  readonly property int firstProfile: 2
  property string query: ""
  property string demoState: ""
  readonly property var filtered: Model.filterProfiles(aws.profiles, query, 40)
  readonly property var shownProfiles: filtered.shown
  readonly property int profileCount: shownProfiles.length
  readonly property bool searchable: aws.profiles.length > 8
  readonly property int lastIndex: firstProfile + Math.max(0, profileCount - 1)
  property int cursor: firstProfile
  property bool cursorActive: false
  property string copyFor: ""
  property int copyIndex: 0
  property string detailsFor: ""

  readonly property var selectedProfile: cursor >= firstProfile && cursor - firstProfile < profileCount ? shownProfiles[cursor - firstProfile] : null
  readonly property bool hasSso: {
    for (var i = 0; i < aws.profiles.length; i++) if (aws.profiles[i].kind === "sso") return true
    return false
  }

  readonly property bool vertical: bar ? bar.vertical : false
  readonly property string labelMode: String(setting("label", "Off"))
  readonly property string barLabel: {
    if (vertical || labelMode === "Off" || !aws.pinned) return labelMode === "Title" && !vertical ? "Omaws" : ""
    if (labelMode === "Title") return "Omaws"
    if (labelMode === "Profile") return aws.pinned.label
    if (labelMode === "Region") return aws.pinned.region
    if (labelMode === "Account") {
      var id = aws.identities[aws.pinned.name]
      return id && id.account ? id.account : aws.pinned.account
    }
    return ""
  }
  readonly property real openPanelIndicatorWidth: barLabel !== "" ? button.paintedContentWidth : 0

  readonly property string stateText: {
    if (!aws.installed) return strings.t("meta.missing")
    if (!aws.pinned) return strings.t("meta.noProfiles")
    var name = aws.pinned.name
    var shown = aws.pinned.label
    var error = aws.errors[name]
    if (error === "expired") return strings.t("meta.expired").arg(shown)
    var id = aws.identities[name]
    if (id && id.ok) return strings.t("meta.identity").arg(shown).arg(id.account)
    if (error) return strings.t("meta.failed").arg(shown)
    return shown
  }

  function hoverAt(index) {
    cursorActive = true
    cursor = index
  }

  function profileByName(name) {
    for (var i = 0; i < aws.profiles.length; i++) if (aws.profiles[i].name === name) return aws.profiles[i]
    return null
  }

  function toggleCopy(profile) {
    if (!profile) return
    copyFor = copyFor === profile.name ? "" : profile.name
    copyIndex = 0
  }

  function copyChoice(index) {
    var options = Model.copyOptions(profileByName(copyFor), aws.identities[copyFor])
    if (index < 0 || index >= options.length) return
    aws.copy(options[index].value)
    copyFor = ""
  }

  function toggleDetails(profile) {
    if (profile) detailsFor = detailsFor === profile.name ? "" : profile.name
  }

  function moveCursor(dx, dy) {
    if (copyFor !== "") {
      if (dx !== 0) {
        var count = Model.copyOptions(profileByName(copyFor), aws.identities[copyFor]).length
        copyIndex = Math.max(0, Math.min(count - 1, copyIndex + dx))
        return
      }
      copyFor = ""
    }
    if (!cursorActive) { cursorActive = true; return }
    cursor = Math.max(0, Math.min(lastIndex, cursor + (dy !== 0 ? dy : dx)))
  }

  function activate() {
    if (copyFor !== "") { copyChoice(copyIndex); return }
    if (cursor === sweepIndex) aws.checkAll()
    else if (cursor === logoutIndex) armLogout()
    else aws.check(selectedProfile)
  }

  // Applied locally first so the panel redraws on the keypress itself; the
  // shell.json write comes back through the bar as the same value.
  function persistSettings(values) {
    var entry = { id: omaws.moduleName }
    for (var existing in omaws.settings) if (existing !== "id") entry[existing] = omaws.settings[existing]
    for (var key in values) entry[key] = values[key]
    omaws.settings = entry
    if (omaws.bar && omaws.bar.shell && typeof omaws.bar.shell.updateEntryInline === "function")
      omaws.bar.shell.updateEntryInline(omaws.moduleName, entry)
  }

  // Signing out ends every SSO session at once, so it waits for a second
  // press within four seconds.
  property bool logoutArmed: false

  function armLogout() {
    if (!logoutArmed) {
      logoutArmed = true
      logoutTimer.restart()
      return
    }
    logoutArmed = false
    aws.logout()
  }

  function pin(profile) {
    if (!profile || !profile.usable) return
    persistSettings({ profile: profile.name })
    aws.flash("pinned")
    aws.check(profile)
  }

  function login(profile) {
    if (profile && aws.login(profile)) close()
  }

  function openShell(profile) {
    if (!profile || !profile.usable) return
    aws.openShell(profile)
    close()
  }

  function openConsole(profile) {
    if (!profile) return
    aws.openConsole(profile)
    close()
  }

  function identityText(profile) {
    if (!profile) return ""
    if (aws.checking[profile.name] === true) return strings.t("identity.checking")
    var id = aws.identities[profile.name]
    if (id && id.ok) return id.principal !== "" ? id.principal : id.account
    var error = aws.errors[profile.name]
    if (error) return strings.t("error." + error)
    return strings.t("identity.unknown")
  }

  function ensureVisible(item) {
    var flick = panel.loadedContent ? panel.loadedContent.flick : null
    if (!flick || !item) return
    var pos = item.mapToItem(flick.contentItem, 0, 0)
    var margin = Style.space(8)
    if (pos.y < flick.contentY + margin) flick.contentY = Math.max(0, pos.y - margin)
    else if (pos.y + item.height > flick.contentY + flick.height - margin)
      flick.contentY = Math.min(Math.max(0, flick.contentHeight - flick.height), pos.y + item.height + margin - flick.height)
  }

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  onOpenedChanged: if (opened) {
    logoutArmed = false
    cursorActive = false
    cursor = firstProfile
    copyFor = ""
    if (panel.loadedContent) panel.loadedContent.flick.contentY = 0
    Qt.callLater(function() { if (panel.loadedContent) panel.loadedContent.forceActiveFocus() })
  } else if (panel.loadedContent) {
    panel.loadedContent.search.text = ""
  }
  onLastIndexChanged: if (cursor > lastIndex) cursor = lastIndex
  onCursorChanged: {
    if (copyFor !== "" && (!selectedProfile || selectedProfile.name !== copyFor)) copyFor = ""
    if (cursor !== logoutIndex) logoutArmed = false
  }

  Timer {
    id: logoutTimer
    interval: 4000
    onTriggered: omaws.logoutArmed = false
  }

  Service {
    id: aws
    settings: omaws.settings
    panelOpen: omaws.opened
    demo: omaws.demoState
  }

  ShellIpc {
    target: omaws.ipcTarget
    function open(): void { omaws.open() }
    function close(): void { omaws.close() }
    function show(): void { omaws.open() }
    function hide(): void { omaws.close() }
    function toggle(): void { omaws.toggle() }
    // The bar's profile and what STS last said about it.
    function status(): string {
      if (!aws.pinned) return "no profiles"
      var id = aws.identities[aws.pinned.name]
      if (id && id.ok) return aws.pinned.name + " " + id.account
      return aws.pinned.name + " " + (aws.errors[aws.pinned.name] || "unchecked")
    }
    function profiles(): string {
      var names = []
      for (var i = 0; i < aws.profiles.length; i++) names.push(aws.profiles[i].name)
      return names.join("\n")
    }
    // check [profile]: ask STS who a profile is; the bar's profile by default.
    function check(name: string): string {
      var p = name === "" ? aws.pinned : omaws.profileByName(name)
      if (!p) return "unknown"
      aws.check(p)
      return "ok"
    }
    function checkAll(): string { aws.checkAll(); return aws.sweeping ? "ok" : "nothing to check" }
    function login(name: string): string {
      var p = name === "" ? aws.pinned : omaws.profileByName(name)
      if (!p) return "unknown"
      return aws.login(p) ? "ok" : "not an SSO profile"
    }
    function logout(): string { aws.logout(); return "ok" }
    function pin(name: string): string {
      var p = omaws.profileByName(name)
      if (!p || !p.usable) return "unknown"
      omaws.pin(p)
      return "ok"
    }
    function openConsole(name: string): string {
      var p = name === "" ? aws.pinned : omaws.profileByName(name)
      if (!p) return "unknown"
      aws.openConsole(p)
      return "ok"
    }
    function openShell(name: string): string {
      var p = name === "" ? aws.pinned : omaws.profileByName(name)
      if (!p || !p.usable) return "unknown"
      aws.openShell(p)
      return "ok"
    }
    // copy <profile> <export|name|account|arn|region>
    function copy(name: string, what: string): string {
      var p = omaws.profileByName(name)
      if (!p) return "unknown"
      var options = Model.copyOptions(p, aws.identities[name])
      for (var o = 0; o < options.length; o++) if (options[o].kind === what) return aws.copy(options[o].value) ? "ok" : "nothing to copy"
      return "this profile has no " + what
    }
    function details(name: string): string {
      var p = omaws.profileByName(name)
      if (!p) return "unknown"
      omaws.toggleDetails(p)
      return omaws.detailsFor !== "" ? "shown" : "hidden"
    }
    function search(text: string): string {
      omaws.query = text
      if (panel.loadedContent) panel.loadedContent.search.text = text
      return String(omaws.profileCount)
    }
    // demo connected|expired|large|empty; demo "" goes back to real.
    function demo(kind: string): string {
      omaws.demoState = ["connected", "expired", "large", "empty"].indexOf(kind) !== -1 ? kind : ""
      return omaws.demoState || "real"
    }
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: omaws.bar
    text: "\u{F0E0F}"
    active: aws.pinnedExpired
    dimmed: !aws.installed || !aws.pinned
    labelText: omaws.barLabel
    tooltipText: omaws.stateText
    onPressed: function(b) {
      if (b === Qt.RightButton) { if (aws.pinned) { if (aws.pinnedExpired) aws.login(aws.pinned); else aws.check(aws.pinned) } }
      else if (b === Qt.MiddleButton) aws.check(aws.pinned)
      else omaws.toggle()
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: omaws
    bar: omaws.bar
    open: omaws.opened
    focusTarget: panel.loadedContent
    contentWidth: panel.fittedContentWidth(Style.space(430))
    contentHeight: panel.fittedContentHeight(panel.loadedContentHeight, Style.space(620))

    content: PanelKeyCatcher {
      id: keys
      property alias flick: flick
      property alias search: search
      blocked: search.activeFocus
      anchors.fill: parent
      implicitHeight: column.implicitHeight
      onMoveRequested: function(dx, dy) { omaws.moveCursor(dx, dy) }
      onActivateRequested: { if (!omaws.cursorActive) omaws.cursorActive = true; else omaws.activate() }
      onCloseRequested: {
        if (omaws.copyFor !== "") omaws.copyFor = ""
        else if (omaws.logoutArmed) omaws.logoutArmed = false
        else omaws.close()
      }
      onTabRequested: function(direction) { omaws.switchPanel(direction) }
      onTextKey: function(t) {
        if (omaws.copyFor !== "" && /^[1-9]$/.test(t)) { omaws.copyChoice(parseInt(t, 10) - 1); return }
        var k = t.toLowerCase()
        var p = omaws.selectedProfile
        if (k === "l") omaws.login(p)
        else if (k === "o") omaws.openConsole(p)
        else if (k === "s") omaws.openShell(p)
        else if (k === "c") omaws.toggleCopy(p)
        else if (k === "i") omaws.toggleDetails(p)
        else if (k === "p") omaws.pin(p)
        else if (k === "a") aws.checkAll()
        else if (k === "r") aws.check(p || aws.pinned)
        else if (k === "/" && search.visible) search.forceActiveFocus()
      }

      Flickable {
        id: flick
        anchors.fill: parent
        contentWidth: width
        contentHeight: column.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height
        ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }

        Column {
          id: column
          width: flick.width
          spacing: Style.space(14)

          PanelHero {
            width: parent.width
            foreground: omaws.foreground
            fontFamily: omaws.fontFamily
            iconOpacity: aws.pinned ? 1.0 : 0.5
            title: "Omaws"
            meta: omaws.stateText
            iconComponent: Component {
              Text {
                textFormat: Text.PlainText
                text: "\u{F0E0F}"
                color: aws.pinnedExpired ? omaws.urgent : omaws.foreground
                font.family: omaws.fontFamily
                font.pixelSize: Style.font.display
              }
            }
            trailingControl: Component {
              Row {
                spacing: Style.space(6)

                HeroButton {
                  visible: aws.installed && aws.profiles.length > 0
                  fontFamily: omaws.fontFamily
                  glyph: "\u{F0450}"
                  tooltip: strings.t("checkAll")
                  opacity: aws.sweeping ? 0.5 : 1
                  hasCursor: omaws.cursorActive && omaws.cursor === omaws.sweepIndex
                  onHovered: omaws.hoverAt(omaws.sweepIndex)
                  onClicked: aws.checkAll()
                }

                HeroButton {
                  visible: aws.installed && omaws.hasSso
                  fontFamily: omaws.fontFamily
                  glyph: "\u{F0343}"
                  tooltip: strings.t("logout")
                  opacity: aws.busy ? 0.5 : 1
                  hasCursor: omaws.cursorActive && omaws.cursor === omaws.logoutIndex
                  onHovered: omaws.hoverAt(omaws.logoutIndex)
                  onClicked: omaws.armLogout()
                }
              }
            }
          }

          Text {
            width: parent.width
            visible: text !== ""
            textFormat: Text.PlainText
            text: omaws.logoutArmed ? strings.t("logout.confirm")
              : aws.flashKey !== "" ? strings.t("status." + aws.flashKey)
              : aws.lastError === "logoutTimeout" ? strings.t("error.logoutTimeout") : aws.lastError
            color: omaws.logoutArmed || (aws.flashKey === "" && aws.lastError !== "") ? omaws.urgent : omaws.dim
            font.family: omaws.fontFamily
            font.pixelSize: Style.font.bodySmall
            wrapMode: Text.WordWrap
          }

          Text {
            visible: aws.profiles.length === 0
            width: parent.width
            textFormat: Text.PlainText
            text: strings.t("profiles.empty")
            color: omaws.dim
            font.family: omaws.fontFamily
            font.pixelSize: Style.font.bodySmall
            wrapMode: Text.WordWrap
          }

          PanelSeparator { foreground: omaws.foreground; visible: aws.profiles.length > 0 }

          TextField {
            id: search
            visible: omaws.searchable
            width: parent.width
            foreground: omaws.foreground
            placeholderText: strings.t("search.placeholder")
            onVisibleChanged: if (!visible && text !== "") text = ""
            onTextChanged: {
              omaws.query = text
              flick.contentY = 0
            }
            onAccepted: {
              if (omaws.profileCount > 0) omaws.hoverAt(omaws.firstProfile)
              keys.forceActiveFocus()
            }
            Keys.onPressed: function(event) {
              if (event.key === Qt.Key_Down || event.key === Qt.Key_Up) {
                if (event.key === Qt.Key_Down && omaws.profileCount > 0) omaws.hoverAt(omaws.firstProfile)
                keys.forceActiveFocus()
                event.accepted = true
              } else if (event.key === Qt.Key_Escape) {
                if (search.text !== "") search.text = ""
                else keys.forceActiveFocus()
                event.accepted = true
              }
            }
          }

          Text {
            visible: aws.profiles.length > 0 && omaws.profileCount === 0
            width: parent.width
            textFormat: Text.PlainText
            text: strings.t("profiles.noMatch")
            color: omaws.dim
            font.family: omaws.fontFamily
            font.pixelSize: Style.font.bodySmall
          }

          Column {
            width: parent.width
            visible: omaws.profileCount > 0
            spacing: Style.space(18)

            Repeater {
              model: omaws.shownProfiles
              delegate: ProfileBlock {}
            }
          }

          Text {
            visible: omaws.filtered.hidden > 0
            width: parent.width
            textFormat: Text.PlainText
            text: strings.tn("profiles.more", omaws.filtered.hidden).arg(Commons.I18n.formatNumber(omaws.filtered.hidden))
            color: omaws.dim
            font.family: omaws.fontFamily
            font.pixelSize: Style.font.caption
            horizontalAlignment: Text.AlignHCenter
          }

          Text {
            visible: aws.profiles.length > 0
            width: parent.width
            topPadding: Style.space(2)
            textFormat: Text.PlainText
            text: strings.t("hint")
            color: omaws.dim
            font.family: omaws.fontFamily
            font.pixelSize: Style.font.caption
            wrapMode: Text.WordWrap
            horizontalAlignment: Text.AlignHCenter
          }
        }
      }
    }
  }

  component ProfileBlock: Column {
    id: block
    required property var modelData
    required property int index
    readonly property var profile: modelData
    readonly property int cursorIndex: omaws.firstProfile + index
    readonly property bool hasCursor: omaws.cursorActive && omaws.cursor === cursorIndex
    readonly property bool lit: hasCursor || headMouse.containsMouse
    readonly property bool isPinned: aws.pinned !== null && aws.pinned.name === profile.name
    readonly property var identity: aws.identities[profile.name]
    readonly property string error: aws.errors[profile.name] || ""
    readonly property bool copying: omaws.copyFor === profile.name
    readonly property bool detailed: omaws.detailsFor === profile.name
    readonly property var copyOptions: copying ? Model.copyOptions(profile, identity) : []

    width: parent ? parent.width : 0
    spacing: Style.space(8)
    onHasCursorChanged: if (hasCursor) omaws.ensureVisible(block)

    Item {
      width: parent.width
      implicitHeight: Math.max(kindIcon.implicitHeight, actions.implicitHeight)

      MouseArea {
        id: headMouse
        anchors.fill: parent
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        onEntered: omaws.hoverAt(block.cursorIndex)
        onClicked: aws.check(block.profile)
      }

      Text {
        id: kindIcon
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        textFormat: Text.PlainText
        text: block.profile.kind === "sso" ? "\u{F0306}" : block.profile.kind === "login" ? "\u{F059F}" : block.profile.kind === "role" ? "\u{F0019}" : block.profile.kind === "process" ? "\u{F0169}" : "\u{F030B}"
        color: block.identity && block.identity.ok ? omaws.accent : block.error === "expired" ? omaws.urgent : omaws.dim
        font.family: omaws.fontFamily
        font.pixelSize: Style.font.heading
      }

      Text {
        id: nameText
        anchors.left: kindIcon.right
        anchors.leftMargin: Style.space(10)
        anchors.verticalCenter: parent.verticalCenter
        // Widths come from the row, not from x positions, so the layout holds
        // when Arabic, Hebrew, Persian or Urdu mirror it.
        width: Math.max(0, Math.min(implicitWidth, parent.width - kindIcon.width - actions.width - Style.space(26)))
        textFormat: Text.PlainText
        text: block.profile.label
        color: block.lit ? omaws.accent : omaws.foreground
        font.family: omaws.fontFamily
        font.pixelSize: Style.font.body
        font.bold: true
        elide: Text.ElideRight
      }

      Text {
        anchors.left: nameText.right
        anchors.leftMargin: Style.space(8)
        anchors.baseline: nameText.baseline
        width: Math.max(0, Math.min(implicitWidth, parent.width - kindIcon.width - nameText.width - actions.width - Style.space(34)))
        textFormat: Text.PlainText
        text: strings.t("kind." + block.profile.kind)
        color: omaws.dim
        font.family: omaws.fontFamily
        font.pixelSize: Style.font.caption
        elide: Text.ElideRight
      }

      Row {
        id: actions
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(2)

        PanelActionButton {
          visible: Model.canLogin(block.profile)
          iconText: "\u{F0342}"
          tooltipText: strings.t("action.login")
          foreground: block.error === "expired" ? omaws.urgent : omaws.foreground
          hoverColor: omaws.accent
          fontFamily: omaws.fontFamily
          enabled: aws.installed && block.profile.usable
          opacity: enabled ? 1 : 0.3
          onHovered: function(h) { if (h) omaws.hoverAt(block.cursorIndex) }
          onClicked: omaws.login(block.profile)
        }

        PanelActionButton {
          iconText: "\u{F03CC}"
          tooltipText: strings.t("action.console")
          foreground: omaws.foreground
          hoverColor: omaws.accent
          fontFamily: omaws.fontFamily
          onHovered: function(h) { if (h) omaws.hoverAt(block.cursorIndex) }
          onClicked: omaws.openConsole(block.profile)
        }

        PanelActionButton {
          iconText: "\u{F018D}"
          tooltipText: strings.t("action.shell")
          foreground: omaws.foreground
          hoverColor: omaws.accent
          fontFamily: omaws.fontFamily
          enabled: block.profile.usable
          opacity: enabled ? 1 : 0.3
          onHovered: function(h) { if (h) omaws.hoverAt(block.cursorIndex) }
          onClicked: omaws.openShell(block.profile)
        }

        PanelActionButton {
          iconText: "\u{F018F}"
          tooltipText: strings.t("action.copy")
          foreground: omaws.foreground
          hoverColor: omaws.accent
          fontFamily: omaws.fontFamily
          onHovered: function(h) { if (h) omaws.hoverAt(block.cursorIndex) }
          onClicked: { omaws.hoverAt(block.cursorIndex); omaws.toggleCopy(block.profile) }
        }

        PanelActionButton {
          iconText: block.isPinned ? "\u{F0403}" : "\u{F0931}"
          tooltipText: strings.t("action.pin")
          foreground: block.isPinned ? omaws.accent : omaws.foreground
          hoverColor: omaws.accent
          fontFamily: omaws.fontFamily
          enabled: block.profile.usable
          onHovered: function(h) { if (h) omaws.hoverAt(block.cursorIndex) }
          onClicked: omaws.pin(block.profile)
        }

        PanelActionButton {
          iconText: block.detailed ? "\u{F0143}" : "\u{F0140}"
          tooltipText: strings.t("action.details")
          foreground: omaws.foreground
          hoverColor: omaws.accent
          fontFamily: omaws.fontFamily
          onHovered: function(h) { if (h) omaws.hoverAt(block.cursorIndex) }
          onClicked: omaws.toggleDetails(block.profile)
        }
      }
    }

    Flow {
      visible: block.copying
      width: parent.width
      spacing: Style.space(6)

      Repeater {
        model: block.copyOptions

        Rectangle {
          id: chip
          required property var modelData
          required property int index
          readonly property bool hot: chipMouse.containsMouse || omaws.copyIndex === index
          implicitWidth: chipText.implicitWidth + Style.space(16)
          implicitHeight: chipText.implicitHeight + Style.space(10)
          radius: Style.cornerRadius
          color: Util.alpha(hot ? omaws.accent : omaws.foreground, hot ? 0.16 : 0.05)

          Text {
            id: chipText
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: strings.t("copy.chip").arg(Commons.I18n.formatNumber(chip.index + 1)).arg(strings.t("copy." + chip.modelData.kind))
            color: chip.hot ? omaws.accent : omaws.foreground
            font.family: omaws.fontFamily
            font.pixelSize: Style.font.caption
          }

          MouseArea {
            id: chipMouse
            anchors.fill: parent
            hoverEnabled: true
            cursorShape: Qt.PointingHandCursor
            onEntered: omaws.copyIndex = chip.index
            onClicked: omaws.copyChoice(chip.index)
          }

          PanelToolTip {
            visible: chipMouse.containsMouse
            fontFamily: omaws.fontFamily
            text: chip.modelData.value
          }
        }
      }
    }

    ValueRow {
      label: strings.t("row.identity")
      value: omaws.identityText(block.profile)
      alarming: block.error !== "" && aws.checking[block.profile.name] !== true
    }

    ValueRow {
      visible: (block.identity && block.identity.account) || block.profile.account !== ""
      label: strings.t("row.account")
      value: block.identity && block.identity.account ? block.identity.account : block.profile.account
    }

    ValueRow {
      visible: block.profile.region !== ""
      label: strings.t("row.region")
      value: block.profile.region
    }

    ValueRow {
      visible: block.detailed && block.profile.role !== ""
      label: strings.t("row.role")
      value: block.profile.role
    }

    ValueRow {
      visible: block.detailed && block.profile.session !== ""
      label: strings.t("row.session")
      value: block.profile.session
    }

    ValueRow {
      visible: block.detailed && block.profile.startUrl !== ""
      label: strings.t("row.startUrl")
      value: block.profile.startUrl
    }

    ValueRow {
      visible: block.detailed && block.profile.sourceProfile !== ""
      label: strings.t("row.source")
      value: Model.display(block.profile.sourceProfile, 64)
    }

    ValueRow {
      visible: block.detailed && !block.profile.usable
      label: strings.t("row.note")
      value: strings.t("profile.unusable")
      alarming: true
    }

    ValueRow {
      visible: block.detailed && block.profile.usable && !block.profile.autoCheck
      label: strings.t("row.note")
      value: strings.t("profile.onRequest")
    }
  }

  component ValueRow: Item {
    id: valueRow
    property string label: ""
    property string value: ""
    property bool alarming: false
    width: parent ? parent.width : 0
    implicitHeight: Math.max(rowLabel.implicitHeight, rowValue.implicitHeight)

    Text {
      id: rowLabel
      width: parent.width * omaws.labelColumnRatio
      anchors.left: parent.left
      anchors.verticalCenter: parent.verticalCenter
      textFormat: Text.PlainText
      text: valueRow.label
      color: omaws.foreground
      font.family: omaws.fontFamily
      font.pixelSize: Style.font.bodySmall
      elide: Text.ElideRight
    }

    Text {
      id: rowValue
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      width: Math.min(implicitWidth, parent.width * (1 - omaws.labelColumnRatio))
      horizontalAlignment: Text.AlignRight
      textFormat: Text.PlainText
      text: valueRow.value
      color: valueRow.alarming ? omaws.urgent : omaws.dim
      font.family: omaws.fontFamily
      font.pixelSize: Style.font.bodySmall
      elide: Text.ElideMiddle
    }
  }
}
