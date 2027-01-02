' The app's network thread: it runs the stage (lib/stage.brs), does what the screen asks,
' and tells the screen what to show.
'
' Asked, through `ask`: {op: "join", code, password}, {op: "leave"}, and {op: "another",
' by}. Told, through `told`: what the stage tells (stage.brs lists it), and view "broken"
' where the Roku gave no sockets.

sub init()
    m.top.functionName = "work"
end sub

sub work()
    port = CreateObject("roMessagePort")
    m.top.ObserveField("ask", port)
    holder = {top: m.top, StageTold: WorkStageTold}
    stage = StageNew(port, holder)
    if not stage.Start() then
        m.top.told = {view: "broken", reason: "", code: "", people: [], shares: 0, showing: 0, name: "", address: "", width: 0, height: 0, pictures: 0}
        return
    end if
    server = ""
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
            if asked.op = "join" then
                site = m.top.site
                if site = "" then site = SiteAddress()
                if server = "" then server = SiteServer(site)
                if server = "" then
                    m.top.told = {view: "refused", reason: "unreachable", code: asked.code, people: [], shares: 0, showing: 0, name: "", address: "", width: 0, height: 0, pictures: 0}
                else
                    stage.Join(server, site, "Roku", asked.code, asked.password)
                end if
            else if asked.op = "leave" then
                stage.Leave()
            else if asked.op = "another" then
                stage.Another(asked.by)
            end if
        else if kind = "roWebSocketEvent" then
            stage.Heard(message)
        end if
        more = stage.Tick()
    end while
end sub

sub WorkStageTold(stage as object, told as object)
    m.top.told = told
end sub
