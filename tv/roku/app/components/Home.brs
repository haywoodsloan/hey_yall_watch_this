' The app's screen. A remote has four arrows, OK, and Back, and that is all anything here
' needs: a room's code is typed on a grid of the letters and digits a code may hold, and in
' a room Left and Right change screens, OK says what is playing, and Back leaves.
'
' The network thread (Work) does the rest. It is asked through its `ask` and tells through
' its `told` (lib/stage.brs lists what). The player reads the share from the address the
' thread gives, which is on this Roku itself.
'
' "Test this Roku" measures what nobody knows until a Roku runs the app: how fast it does
' the app's arithmetic, and whether its player takes the app's stream (the thread's
' `tested`). It plays a clip of four seconds, with its sound and, if that fails, without.

sub init()
    m.top.backgroundUri = ""
    m.top.backgroundColor = "0x0E1014FF"
    ' The site's colors (web/css/app.css).
    m.TEXT = "0xE9EBF0FF"
    m.MUTED = "0x99A2B3FF"
    m.ACCENT = "0xFFB020FF"
    m.INK = "0x1C1400FF"
    m.RAISED = "0x1E222BFF"
    m.DANGER = "0xFF6B6BFF"
    ' What a room's code may hold, and how long it may be (server/hywt/protocol.py).
    m.ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    m.SHORTEST = 5
    m.LONGEST = 12
    m.HINT = "Ask someone in the room for its code."

    ' How long the player has to start the test clip, and how long it is then watched.
    m.START_MS = 15000
    m.WATCH_MS = 12000

    m.home = m.top.FindNode("home")
    m.test = m.top.FindNode("test")
    m.busy = m.top.FindNode("busy")
    m.room = m.top.FindNode("room")
    m.empty = m.top.FindNode("empty")
    m.caption = m.top.FindNode("caption")
    m.player = m.top.FindNode("player")
    m.codeWords = m.top.FindNode("code")
    m.say = m.top.FindNode("say")
    style("title", 64, true, m.ACCENT)
    style("prompt", 44, false, m.TEXT)
    style("code", 72, true, m.TEXT)
    style("say", 34, false, m.MUTED)
    style("busyTitle", 56, true, m.TEXT)
    style("busyHint", 36, false, m.MUTED)
    style("emptyTitle", 56, true, m.TEXT)
    style("emptyHint", 36, false, m.MUTED)
    style("roomLine", 30, false, m.MUTED)
    style("captionWords", 36, false, m.TEXT)
    style("testTitle", 48, true, m.ACCENT)
    style("testLines", 29, false, m.TEXT)
    style("testFoot", 29, false, m.MUTED)
    m.top.FindNode("codeBack").color = m.RAISED

    m.view = "home"
    m.code = ""
    m.password = ""
    m.at = {row: 0, column: 0}
    m.wanted = false
    m.playing = ""
    m.tries = 0
    m.shown = -1
    m.told = invalid
    m.details = false
    m.noted = ""
    m.cameFrom = 0
    m.measured = []
    m.played = []
    m.phase = ""
    m.fed = 0
    m.playedAt = -1
    m.startedAt = 0
    m.clock = CreateObject("roTimespan")
    buildKeys()
    showHome(m.HINT, false)

    m.captionTimer = m.top.FindNode("captionTimer")
    m.captionTimer.ObserveField("fire", "onCaptionTimer")
    m.retryTimer = m.top.FindNode("retryTimer")
    m.retryTimer.ObserveField("fire", "onRetry")
    m.player.ObserveField("state", "onPlayerState")
    m.testTimer = m.top.FindNode("testTimer")
    m.testTimer.ObserveField("fire", "onTestTimer")

    m.work = CreateObject("roSGNode", "Work")
    m.work.ObserveField("told", "onTold")
    m.work.ObserveField("tested", "onTested")
    m.work.control = "RUN"
    m.top.SetFocus(true)
end sub

sub onSite()
    m.work.site = m.top.site
end sub

' A line for whoever develops the app: the Roku shows it to a developer's computer alone. It
' never holds a room's code, a name, or a password.
sub note(text as string)
    print "[hywt] " + text
end sub

sub style(id as string, size as integer, bold as boolean, color as string)
    label = m.top.FindNode(id)
    label.font = sized(size, bold)
    label.color = color
end sub

function sized(size as integer, bold as boolean) as object
    font = CreateObject("roSGNode", "Font")
    font.uri = "font:SystemFontFile"
    if bold then font.uri = "font:BoldSystemFontFile"
    font.size = size
    return font
end function

' ---- Typing a code ----

sub buildKeys()
    holder = m.top.FindNode("keys")
    m.keys = []
    for row = 0 to 3
        list = []
        for column = 0 to 7
            index = row * 8 + column
            if index < Len(m.ALPHABET) then
                list.Push(makeKey(holder, Mid(m.ALPHABET, index + 1, 1), 44, column * 132, row * 104, 120))
            else
                list.Push(makeKey(holder, "Delete", 28, column * 132, row * 104, 120))
            end if
        end for
        m.keys.Push(list)
    end for
    ' Under the grid: Join, six keys wide, and the test, two.
    m.keys.Push([makeKey(holder, "Join", 40, 0, 424, 780), makeKey(holder, "Test this Roku", 26, 792, 424, 252)])
end sub

function makeKey(holder as object, text as string, size as integer, x as integer, y as integer, width as integer) as object
    group = holder.CreateChild("Group")
    group.translation = [x, y]
    back = group.CreateChild("Rectangle")
    back.width = width
    back.height = 92
    words = group.CreateChild("Label")
    words.width = width
    words.height = 92
    words.horizAlign = "center"
    words.vertAlign = "center"
    words.text = text
    words.font = sized(size, true)
    return {back: back, words: words, text: text}
end function

' Draws the code and the grid as they stand.
sub paint()
    text = ""
    for i = 1 to Len(m.code)
        text = text + Mid(m.code, i, 1) + " "
    end for
    if Len(m.code) < m.LONGEST then text = text + "_"
    m.codeWords.text = text
    for row = 0 to m.keys.Count() - 1
        list = m.keys[row]
        for column = 0 to list.Count() - 1
            key = list[column]
            if row = m.at.row and column = m.at.column then
                key.back.color = m.ACCENT
                key.words.color = m.INK
            else
                key.back.color = m.RAISED
                key.words.color = m.TEXT
            end if
        end for
    end for
end sub

sub showHome(words as string, wrong as boolean)
    m.view = "home"
    m.home.visible = true
    m.busy.visible = false
    m.room.visible = false
    m.test.visible = false
    m.say.text = words
    m.say.color = m.MUTED
    if wrong then m.say.color = m.DANGER
    paint()
end sub

sub typed(char as string)
    if Len(m.code) >= m.LONGEST then return
    m.code = m.code + char
    m.password = ""
    m.say.text = m.HINT
    m.say.color = m.MUTED
    paint()
end sub

sub erased()
    if m.code = "" then return
    m.code = Left(m.code, Len(m.code) - 1)
    m.password = ""
    paint()
end sub

sub join()
    if Len(m.code) < m.SHORTEST then
        showHome("A room code has at least 5 letters or digits.", true)
        return
    end if
    m.wanted = true
    hint = ""
    if m.password <> "" then hint = "A room with a password takes a Roku a little longer."
    showBusy("Joining " + m.code + Chr(8230), hint)
    m.work.ask = {op: "join", code: m.code, password: m.password}
end sub

sub leave()
    m.wanted = false
    play("")
    m.work.ask = {op: "leave"}
    showHome(m.HINT, false)
end sub

sub showBusy(title as string, hint as string)
    m.view = "busy"
    m.home.visible = false
    m.room.visible = false
    m.test.visible = false
    m.busy.visible = true
    m.top.FindNode("busyTitle").text = title
    m.top.FindNode("busyHint").text = hint
end sub

' Moves around the grid. Under its four rows are two buttons: Join below the first six
' columns, and the test below the last two.
sub moved(rows as integer, columns as integer)
    last = m.keys.Count() - 1
    row = m.at.row + rows
    column = m.at.column + columns
    if row < 0 or row > last then return
    if m.at.row = last and row = last then
        if column < 0 or column > 1 then return
    else if row = last then
        m.cameFrom = m.at.column
        column = 0
        if m.at.column > 5 then column = 1
    else if m.at.row = last then
        ' Up goes back to the column it was come down from, if that is above this button.
        column = m.cameFrom
        if m.at.column = 0 and column > 5 then column = 5
        if m.at.column = 1 and column < 6 then column = 6
    else if column < 0 or column > 7 then
        return
    end if
    m.at = {row: row, column: column}
    paint()
end sub

sub pressed()
    key = m.keys[m.at.row][m.at.column]
    if key.text = "Join" then
        join()
    else if key.text = "Test this Roku" then
        startTest()
    else if key.text = "Delete" then
        erased()
    else
        typed(key.text)
    end if
end sub

' ---- A password ----

sub askPassword(words as string)
    dialog = CreateObject("roSGNode", "StandardKeyboardDialog")
    dialog.title = words
    dialog.message = ["Type the room's password, then choose Join."]
    dialog.buttons = ["Join", "Cancel"]
    dialog.textEditBox.secureMode = true
    dialog.ObserveField("buttonSelected", "onPasswordButton")
    m.top.dialog = dialog
end sub

sub onPasswordButton()
    dialog = m.top.dialog
    if dialog = invalid then return
    chosen = dialog.buttonSelected
    text = dialog.text
    dialog.close = true
    if chosen = 0 and text <> "" then
        m.password = text
        join()
    end if
end sub

' ---- What the network thread tells ----

sub onTold()
    told = m.work.told
    if told = invalid then return
    line = "told view=" + told.view + " reason=" + told.reason + " shares=" + told.shares.ToStr() + " showing=" + told.showing.ToStr() + " size=" + told.width.ToStr() + "x" + told.height.ToStr() + " address=" + told.address
    if told.away then line = line + " away"
    if line <> m.noted then note(line)
    m.noted = line
    view = told.view
    if view = "broken" then
        words = "This Roku gave the app no network connection. Close the app and open it again."
        if told.reason <> "" then words = "The app stopped on an error: " + told.reason
        m.wanted = false
        play("")
        showHome(words, true)
    else if not m.wanted then
        ' Word of a room this screen has left already.
    else if view = "room" then
        showRoom(told)
    else if view = "refused" or view = "closed" then
        m.wanted = false
        play("")
        showHome(wordsFor(told.reason), true)
        if told.reason = "password_required" or told.reason = "wrong_password" then askPassword(wordsFor(told.reason))
    end if
end sub

' The site's words for why a room can't be joined or was lost (ERROR_TEXT in
' web/js/net/protocol.js), as far as they fit an app.
function wordsFor(reason as string) as string
    words = {
        protocol_version: "This app is out of date. Update it to get the current version."
        invalid_join: "That room code is not valid."
        room_not_found: "No room has that code. Check it with whoever invited you."
        room_full: "That room is full."
        password_required: "This room needs a password."
        wrong_password: "That password is not right."
        try_later: "Too many wrong passwords for this room. Wait a minute and try again."
        slow_down: "Too many tries from your network. Wait a few minutes and try again."
        kicked: "The room owner kicked you from the room."
        unreachable: "The server could not be reached."
    }
    if words.DoesExist(reason) then return words[reason]
    return "The room could not be joined."
end function

' ---- The room ----

sub showRoom(told as object)
    m.view = "room"
    m.home.visible = false
    m.busy.visible = false
    m.test.visible = false
    m.room.visible = true
    m.told = told
    if told.address <> m.playing then play(told.address)
    if told.showing <> m.shown then
        m.shown = told.showing
        if told.showing > 0 then raiseCaption()
    end if
    paintRoom()
end sub

sub paintRoom()
    told = m.told
    if told = invalid then return
    title = "Nobody is sharing a screen yet"
    hint = "It shows here as soon as someone in the room shares theirs."
    if m.tries > 5 then
        title = "This Roku could not play the screen"
        hint = "Its player turned the stream down."
    else if told.showing > 0 then
        title = whose(told.name) + " is starting" + Chr(8230)
        hint = ""
    end if
    m.top.FindNode("emptyTitle").text = title
    m.top.FindNode("emptyHint").text = hint
    people = "Nobody else is here right now."
    if told.people.Count() > 0 then people = "With " + listed(told.people)
    ' The site's word for a server it is trying to reach again.
    if told.away then people = "Reconnecting" + Chr(8230)
    m.top.FindNode("roomLine").text = "Room " + told.code + "  " + Chr(183) + "  " + people
    m.empty.visible = told.address = "" or m.tries > 5
    words = whose(told.name)
    if told.shares > 1 then words = words + "  " + Chr(183) + "  " + told.showing.ToStr() + " of " + told.shares.ToStr() + "  " + Chr(183) + "  Left and Right change screens"
    if m.details and told.width > 0 then words = words + "  " + Chr(183) + "  " + told.width.ToStr() + Chr(215) + told.height.ToStr()
    m.top.FindNode("captionWords").text = words
    if told.showing = 0 then m.caption.visible = false
end sub

function whose(name as string) as string
    if name = "" then return "A screen"
    return name + "'s screen"
end function

' Names as a sentence lists them: "Ana", "Ana and Ben", "Ana, Ben, and Cy".
function listed(names as object) as string
    count = names.Count()
    if count = 1 then return names[0]
    if count = 2 then return names[0] + " and " + names[1]
    text = ""
    shown = count
    if count > 5 then shown = 4
    for i = 0 to shown - 2
        text = text + names[i] + ", "
    end for
    if shown < count then return text + names[shown - 1] + ", and " + (count - shown).ToStr() + " others"
    return text + "and " + names[count - 1]
end function

' Shows the caption for a few seconds.
sub raiseCaption()
    m.caption.visible = true
    m.captionTimer.control = "stop"
    m.captionTimer.control = "start"
end sub

sub onCaptionTimer()
    m.caption.visible = false
    m.details = false
end sub

' ---- The player ----

' Plays the stream at `address`, or nothing for "".
sub play(address as string)
    m.playing = address
    m.tries = 0
    m.retryTimer.control = "stop"
    if address = "" then
        m.player.control = "stop"
        m.player.visible = false
        return
    end if
    start()
end sub

sub start()
    ' The whole screen in a room, and a corner of it in the test.
    m.player.translation = [0, 0]
    m.player.width = 1920
    m.player.height = 1080
    if m.view = "test" then
        m.player.translation = [1184, 630]
        m.player.width = 640
        m.player.height = 360
    end if
    content = CreateObject("roSGNode", "ContentNode")
    content.url = m.playing
    content.streamFormat = "mkv"
    content.live = true
    m.player.content = content
    m.player.visible = true
    m.player.control = "play"
    note("play " + m.playing)
    ' A share that starts is a reason for the screen saver to wait, as a key is.
    CreateObject("roAppManager").UpdateLastKeyPressTime()
end sub

sub onPlayerState()
    state = m.player.state
    if m.view = "test" then
        note("player " + state)
        if state = "playing" and m.playedAt < 0 then m.playedAt = m.clock.TotalMilliseconds()
        return
    end if
    if state = "error" then
        note("player error " + m.player.errorCode.ToStr())
        again()
    else if state = "finished" then
        note("player finished")
        again()
    else
        note("player " + state)
        if state = "playing" then
            m.tries = 0
            paintRoom()
        end if
    end if
end sub

' The player stopped while there is a stream to play: a moment later it is started again,
' a few times over.
sub again()
    if m.playing = "" then return
    m.tries = m.tries + 1
    if m.tries > 5 then
        paintRoom()
        return
    end if
    m.retryTimer.control = "stop"
    m.retryTimer.control = "start"
end sub

sub onRetry()
    if m.playing <> "" and m.view = "room" and m.tries <= 5 then start()
end sub

' ---- The test of this Roku ----

sub startTest()
    m.view = "test"
    m.home.visible = false
    m.busy.visible = false
    m.room.visible = false
    m.test.visible = true
    m.measured = []
    m.played = []
    m.phase = "measuring"
    note("test started")
    paintTest()
    m.work.ask = {op: "test"}
end sub

sub endTest()
    m.testTimer.control = "stop"
    m.phase = ""
    play("")
    m.work.ask = {op: "clip", play: false}
end sub

sub paintTest()
    text = ""
    for each line in m.measured
        text = text + line + Chr(10)
    end for
    for each line in m.played
        text = text + line + Chr(10)
    end for
    m.top.FindNode("testLines").text = text
    foot = "Measuring" + Chr(8230)
    if m.phase = "sound" or m.phase = "silent" then
        foot = "Now the player. A bar should cross the small picture every 2 seconds"
        if m.phase = "sound" then foot = foot + ", with a beep as it sets off"
        foot = foot + "."
    else if m.phase = "done" then
        foot = "Done. A photo of this screen says it all. Back returns."
    end if
    m.top.FindNode("testFoot").text = foot
end sub

sub onTested()
    tested = m.work.tested
    if tested = invalid or m.view <> "test" then return
    if tested.lines.Count() <> m.measured.Count() then
        for i = m.measured.Count() to tested.lines.Count() - 1
            note("test: " + tested.lines[i])
        end for
        m.measured = tested.lines
        paintTest()
    end if
    m.fed = tested.fed
    if m.phase = "measuring" and tested.done then
        tryPlayer("sound")
    else if (m.phase = "sound" or m.phase = "silent") and tested.address <> m.playing then
        if tested.address = "none" then
            m.played.Push("The player: the test clip is missing from this copy of the app.")
            note("test: no clip")
            finishTest()
        else if tested.address <> "" then
            m.playedAt = -1
            m.startedAt = m.clock.TotalMilliseconds()
            play(tested.address)
        end if
    end if
end sub

' Gives the player the clip, with its sound or without.
sub tryPlayer(phase as string)
    m.phase = phase
    m.startedAt = m.clock.TotalMilliseconds()
    m.playedAt = -1
    play("")
    m.work.ask = {op: "clip", play: true, sound: phase = "sound"}
    m.testTimer.control = "start"
    paintTest()
end sub

' Twice a second while the player has the clip: whether it started, and once it has played
' for a while, how far behind what it was given it plays.
sub onTestTimer()
    if m.phase <> "sound" and m.phase <> "silent" then return
    if m.playing = "" then return
    now = m.clock.TotalMilliseconds()
    state = m.player.state
    what = "Roku's player, picture and sound: "
    if m.phase = "silent" then what = "Roku's player, picture alone: "
    line = ""
    if state = "error" then
        line = what + "error " + m.player.errorCode.ToStr() + ", " + m.player.errorMsg + "."
    else if m.playedAt < 0 and now - m.startedAt > m.START_MS then
        line = what + "still " + state + " after " + seconds(now - m.startedAt) + "."
    else if m.playedAt >= 0 and now - m.playedAt > m.WATCH_MS then
        behind = m.fed - Int(m.player.position * 1000)
        line = what + "plays. It started after " + seconds(m.playedAt - m.startedAt) + " and runs " + seconds(behind) + " behind."
        if state <> "playing" then line = line + " It is " + state + " now."
        formats = m.player.videoFormat + " " + m.player.audioFormat
        if formats <> " " then line = line + " It reads: " + formats + "."
    end if
    if line = "" then return
    m.played.Push(line)
    note("test: " + line)
    ' Without its sound the clip is tried only where it failed with it.
    if m.phase = "sound" and (state = "error" or m.playedAt < 0) then
        tryPlayer("silent")
    else
        finishTest()
    end if
end sub

sub finishTest()
    m.testTimer.control = "stop"
    m.phase = "done"
    play("")
    m.work.ask = {op: "clip", play: false}
    note("test done")
    paintTest()
end sub

' Milliseconds as "1.2 s".
function seconds(ms as integer) as string
    tenths = (ms + 50) \ 100
    if tenths < 0 then tenths = 0
    return (tenths \ 10).ToStr() + "." + (tenths mod 10).ToStr() + " s"
end function

' ---- The remote ----

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return key <> "back"
    if m.view = "home" then
        if key = "back" then return false
        if key = "up" then
            moved(-1, 0)
        else if key = "down" then
            moved(1, 0)
        else if key = "left" then
            moved(0, -1)
        else if key = "right" then
            moved(0, 1)
        else if key = "OK" then
            pressed()
        else if key = "play" then
            join()
        else if key = "replay" or key = "rev" or key = "backspace" then
            erased()
        else if Left(key, 4) = "Lit_" and Len(key) = 5 then
            char = UCase(Mid(key, 5))
            if Instr(1, m.ALPHABET, char) > 0 then typed(char)
        end if
        return true
    end if
    if key = "back" then
        if m.view = "test" then
            endTest()
            showHome(m.HINT, false)
        else
            leave()
        end if
    else if m.view = "room" then
        if key = "left" then
            m.work.ask = {op: "another", by: -1}
        else if key = "right" then
            m.work.ask = {op: "another", by: 1}
        else if key = "OK" and m.told <> invalid then
            if m.told.showing > 0 then
                m.details = true
                paintRoom()
                raiseCaption()
            end if
        end if
    end if
    return true
end function
