' Serves one made-up program from the app's own server (serve.brs) for
' tests/roku/brs-play.test.cjs, with no room and no share: a head, then pictures of the sizes
' the test names, each byte its place in its picture (the low eight bits of it).
'
' The input is {sizes, within}. It tells {address}, and {done} once the reader has been sent
' everything, or when `within` ms are up.

sub main(args as dynamic)
    input = ParseJson(ReadAsciiFile("pkg:/input.json"))
    port = CreateObject("roMessagePort")
    serve = ServeNew(port)
    if not serve.Listen() then
        print "=> "; FormatJson({error: "no server"})
        return
    end if
    feed = {head: Utf8("head"), program: 1, sizes: input.sizes, joined: 0, Join: RigJoin, Leave: RigLeave}
    serve.Show(feed)
    print "=> "; FormatJson({address: serve.address + "/live-1.mkv"})
    clock = CreateObject("roTimespan")
    while clock.TotalMilliseconds() < input.within
        wait(5, port)
        serve.Tick(clock.TotalMilliseconds())
        if feed.joined > 0 and serve.links.Count() = 0 then exit while
    end while
    serve.Close()
    print "=> "; FormatJson({done: true})
end sub

function RigJoin(reader as object) as boolean
    reader.Write(m.head)
    for each size in m.sizes
        ' 256 bytes that count up, doubled until they are enough.
        picture = CreateObject("roByteArray")
        for i = 0 to 255
            picture.Push(i)
        end for
        while picture.Count() < size
            picture.Append(picture)
        end while
        reader.Write(picture.Slice(0, size))
    end for
    reader.Finish()
    m.joined = m.joined + 1
    return true
end function

sub RigLeave(reader as object)
end sub
