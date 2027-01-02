' The app's network thread: it runs the stage (lib/stage.brs), does what the screen asks,
' and tells the screen what to show.
'
' Asked, through `ask`:
'   {op: "join", code, password}   join a room
'   {op: "leave"}                  leave it
'   {op: "another", by}            show the share `by` places on
'   {op: "test"}                   measure this Roku (lib/bench.brs)
'   {op: "clip", play, sound}      give the player the test clip (lib/clip.brs), or stop
'
' Told, through `told`: what the stage tells (stage.brs lists it). View "broken" is this
' thread's own: the Roku gave no sockets (no reason), or the thread hit an error and
' stopped (the reason says which).
'
' Told, through `tested`: {lines, done, address, fed}. `lines` are the measurements so far
' and `done` whether they are all there. While the clip plays, `address` is where the
' player reads it and `fed` how many milliseconds of it have been given.

sub init()
    m.top.functionName = "work"
end sub

sub work()
    try
        WorkLoop(m.top)
    catch thrown
        m.top.told = WorkView("broken", Problem(thrown), "")
    end try
end sub

' What the screen is told outside a room.
function WorkView(view as string, reason as string, code as string) as object
    return {view: view, reason: reason, code: code, people: [], shares: 0, showing: 0, name: "", address: "", width: 0, height: 0, pictures: 0}
end function

sub WorkLoop(top as object)
    port = CreateObject("roMessagePort")
    top.ObserveField("ask", port)
    holder = {top: top, address: "", programs: 1000, StageTold: WorkStageTold, FeedProgram: WorkFeedProgram}
    stage = StageNew(port, holder)
    if not stage.Start() then
        top.told = WorkView("broken", "", "")
        return
    end if
    holder.serve = stage.serve
    server = ""
    bench = invalid
    clip = invalid
    feed = invalid
    lines = []
    toldAt = 0
    more = false
    while true
        if more then
            message = port.GetMessage()
        else
            message = Wait(5, port)
        end if
        kind = type(message)
        if kind = "roSGNodeEvent" then
            asked = message.GetData()
            site = top.site
            if site = "" then site = SiteAddress()
            if asked.op = "join" then
                if server = "" then server = SiteServer(site)
                if server = "" then
                    top.told = WorkView("refused", "unreachable", asked.code)
                else
                    stage.Join(server, site, "Roku", asked.code, asked.password)
                end if
            else if asked.op = "leave" then
                stage.Leave()
            else if asked.op = "another" then
                stage.Another(asked.by)
            else if asked.op = "test" then
                bench = BenchNew(stage.net.curve, site)
                lines = bench.lines
                top.tested = {lines: [], done: false, address: "", fed: 0}
            else if asked.op = "clip" then
                if feed <> invalid then feed.Close()
                stage.serve.Show(invalid)
                clip = invalid
                feed = invalid
                holder.address = ""
                if asked.play = true then clip = ClipNew("pkg:/test/clip.bin")
                if clip <> invalid then
                    feed = FeedNew(holder)
                    ' Numbered apart from a room's programs, and on from the last clip's.
                    feed.program = holder.programs
                    stage.serve.Show(feed)
                    clip.Play(feed, asked.sound = true, stage.net.Now())
                else if asked.play = true then
                    holder.address = "none"
                end if
                top.tested = {lines: lines, done: true, address: holder.address, fed: 0}
            end if
        else if kind = "roWebSocketEvent" then
            stage.Heard(message)
        end if
        more = stage.Tick()
        if bench <> invalid then
            going = bench.Advance()
            top.tested = {lines: bench.lines, done: not going, address: "", fed: 0}
            if not going then bench = invalid
        end if
        if clip <> invalid then
            now = stage.net.Now()
            clip.Tick(now)
            feed.Tick(now)
            if now - toldAt >= 250 then
                toldAt = now
                top.tested = {lines: lines, done: true, address: holder.address, fed: clip.fed}
            end if
        end if
    end while
end sub

sub WorkStageTold(stage as object, told as object)
    m.top.told = told
end sub

' The clip's feed began a program.
sub WorkFeedProgram(feed as object, number as integer)
    m.programs = number
    m.address = m.serve.address + "/live-" + number.ToStr() + ".mkv"
end sub
