' The app's start: one screen, whose scene (components/Home) is the whole app.

sub main(args as dynamic)
    screen = CreateObject("roSGScreen")
    port = CreateObject("roMessagePort")
    screen.SetMessagePort(port)
    scene = screen.CreateScene("Home")
    ' A copy installed by a developer may be pointed at another copy of the site, as the
    ' tests do: launch it with site=http://host:port.
    if args <> invalid and CreateObject("roAppInfo").IsDev() then
        if GetInterface(args.site, "ifString") <> invalid then scene.site = args.site
    end if
    screen.Show()
    while true
        message = Wait(0, port)
        if type(message) = "roSGScreenEvent" then
            if message.IsScreenClosed() then return
        end if
    end while
end sub
