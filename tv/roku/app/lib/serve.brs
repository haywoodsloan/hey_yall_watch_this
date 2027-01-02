' The address Roku's player reads a stream from. The player takes an address and nothing
' else, so the app runs a web server for it on the Roku's own loopback address, which
' nothing outside the Roku can reach, and serves what the feed makes (feed.brs) at
'
'     http://127.0.0.1:<port>/live-<program>.mkv
'
' The answer has no stated length: it is written as the feed makes it, for as long as the
' program lasts. A new program has a new address, so a player still reading the old one is
' never handed the new one's bytes.
'
' The thread that owns it calls Tick every few milliseconds with the time. Sockets are only
' ever asked what they have and given what they take, so nothing here waits.

function ServeNew(port as object) as object
    return {
        port: port
        listener: invalid
        address: ""
        links: {}
        count: 0
        feed: invalid
        PIECE: 32768
        Listen: ServeListen
        Show: ServeShow
        Tick: ServeTick
        Answer: ServeAnswer
        Drop: ServeDrop
        Close: ServeClose
    }
end function

' Opens the server on a port of the Roku's choosing. False where it can't be had.
function ServeListen() as boolean
    listener = CreateObject("roStreamSocket")
    address = CreateObject("roSocketAddress")
    address.SetAddress("127.0.0.1:0")
    if not listener.SetAddress(address) then return false
    listener.SetMessagePort(m.port)
    listener.NotifyReadable(true)
    if not listener.Listen(4) then return false
    m.listener = listener
    m.address = "http://127.0.0.1:" + listener.GetAddress().GetPort().ToStr()
    return true
end function

' The feed to serve, or invalid for none. Whoever reads another is let go.
sub ServeShow(feed as dynamic)
    for each id in m.links.Keys()
        m.Drop(m.links[id])
    end for
    m.feed = feed
end sub

sub ServeTick(now as integer)
    if m.listener = invalid then return
    while m.listener.IsReadable()
        socket = m.listener.Accept()
        if socket = invalid then exit while
        socket.SetMessagePort(m.port)
        socket.NotifyReadable(true)
        m.count = m.count + 1
        m.links[m.count.ToStr()] = {
            id: m.count
            socket: socket
            state: "asking"
            asked: ""
            since: now
            pending: []
            at: 0
            queued: 0
            Write: LinkWrite
            Finish: LinkFinish
        }
    end while
    for each id in m.links.Keys()
        link = m.links[id]
        gone = false
        if link.socket.IsReadable() then
            ' A request, or the end: a player that has its answer says nothing more.
            text = link.socket.ReceiveStr(2048)
            if not IsText(text) then text = ""
            if text = "" then
                gone = true
            else if link.state = "asking" then
                link.asked = link.asked + text
                if Instr(1, link.asked, Chr(13) + Chr(10) + Chr(13) + Chr(10)) > 0 then
                    m.Answer(link)
                else if Len(link.asked) > 8192 then
                    gone = true
                end if
            end if
        else if link.state = "asking" then
            gone = now - link.since > 5000
        end if
        while not gone and link.pending.Count() > 0
            block = link.pending[0]
            ' In pieces: a socket may refuse a write it can't take whole, and a first picture
            ' can be hundreds of kilobytes.
            size = block.Count() - link.at
            if size > m.PIECE then size = m.PIECE
            sent = link.socket.Send(block, link.at, size)
            if GetInterface(sent, "ifInt") = invalid then sent = -1
            if sent < 0 then
                ' A socket that takes no more just now is no failure.
                gone = not (link.socket.eAgain() or link.socket.eWouldBlock())
                exit while
            end if
            link.at = link.at + sent
            link.queued = link.queued - sent
            ' It took less than it was given: it is full for now.
            if sent < size then exit while
            if link.at >= block.Count() then
                link.pending.Shift()
                link.at = 0
            end if
        end while
        ' A player that stopped reading is no longer playing what is live.
        if link.queued > 8000000 then gone = true
        if link.state = "ending" and link.pending.Count() = 0 then gone = true
        if gone then m.Drop(link)
    end for
end sub

' Answers a request: the stream of the program it names, or that there is none.
sub ServeAnswer(link as object)
    line = link.asked.Split(Chr(13) + Chr(10))[0]
    words = line.Split(" ")
    ending = Chr(13) + Chr(10)
    found = []
    if words.Count() >= 2 then found = CreateObject("roRegex", "^/live-(\d+)\.mkv(\?.*)?$", "").Match(words[1])
    ' A player that asks for the stream from partway in has lost its place in it.
    partway = CreateObject("roRegex", "\r\nrange: *bytes=0*[1-9]", "i").IsMatch(link.asked)
    current = false
    if found.Count() >= 2 and m.feed <> invalid then
        if m.feed.head <> invalid and found[1] = m.feed.program.ToStr() then current = true
    end if
    link.state = "open"
    if not current or partway or (words[0] <> "GET" and words[0] <> "HEAD") then
        status = "404 Not Found"
        if current and partway then status = "416 Range Not Satisfiable"
        link.Write(Utf8("HTTP/1.1 " + status + ending + "Content-Length: 0" + ending + "Connection: close" + ending + ending))
        link.Finish()
        return
    end if
    link.Write(Utf8("HTTP/1.1 200 OK" + ending + "Content-Type: video/x-matroska" + ending + "Cache-Control: no-store" + ending + "Connection: close" + ending + ending))
    if words[0] = "HEAD" then
        link.Finish()
    else
        m.feed.Join(link)
    end if
end sub

sub ServeDrop(link as object)
    if not m.links.DoesExist(link.id.ToStr()) then return
    m.links.Delete(link.id.ToStr())
    if m.feed <> invalid then m.feed.Leave(link)
    link.state = "closed"
    link.pending = []
    link.socket.Close()
end sub

sub ServeClose()
    m.Show(invalid)
    if m.listener <> invalid then m.listener.Close()
    m.listener = invalid
end sub

' Bytes for a link's player, sent as its socket takes them.
sub LinkWrite(block as object)
    if m.state <> "open" then return
    m.pending.Push(block)
    m.queued = m.queued + block.Count()
end sub

' Nothing more will be written: the link closes once what was written is sent.
sub LinkFinish()
    if m.state = "open" then m.state = "ending"
end sub
