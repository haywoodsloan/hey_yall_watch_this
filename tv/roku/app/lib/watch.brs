' A Roku's watch of one stream: asking a source for it, taking it on a data channel, and
' opening what comes (web/js/streams.js, engine/direct.js, and engine/watch.js are the
' page's, and tv/roku/ref/watch.mjs is this file in JavaScript). To a source it is a viewer
' from before the lanes, reports, and timing: everything comes on the stream's one ordered
' channel, and nobody is ever put under it.
'
' Whoever asked for the watch hears of it:
'
'   WatchConfig(watch, layer, config, text)   a layer's configuration as the sharer's page
'                                             wrote it, parsed and as it came
'   WatchPicture(watch, picture)              one encoded picture: {layer, key, stamp, bytes,
'                                             at}
'   WatchSound(watch, sound)                  one Opus packet: {stamp, bytes, at}
'
' A picture or a sound is `bytes` from `at` on, and its `stamp` is in microseconds on the
' sharer's clock.
'
' The numbers are state.js's. A message is [2, kind, flags] and a body. Kinds: ACCEPTED 0,
' CONFIG 1, VIDEO 2, AUDIO 3, LAYER 5, LEAVE 8, and KEY_ASK 15. Flags: KEY 1, START 2,
' END 4, and FULL 8. A source offers, in ACCEPTED: the full layer (LAYERS, 1), requests for a
' plain codec (FORMS, 16), and keyframe asks (KEYS, 64). A request is for the world layer
' (0), the full one (1), or the full one in H.264 (2).
'
' The waits are the stand-in's: 300 ms between requests, 1 s between keyframe asks, 8 s for
' a source to answer an ask and then to bring its first message, and 1 s before asking again
' once a source let the watch go. A watch sent to the relay, which a Roku does not use, asks
' again after 10 s, then twice as long each time, up to 60 s. A live stream is never quiet
' for 5 s: a still screen is sent again twice a second, and silence a few times a second. A
' source that quiet is gone, and the watch asks again.

function WatchNew(room as object, sharer as integer, kind as string, hears as object, full = true as boolean) as object
    watch = {
        room: room
        sharer: sharer
        kind: kind
        hears: hears
        full: full
        label: sharer.ToStr() + ":" + kind
        state: "idle"
        keys: {}
        keyOrder: []
        via: []
        relays: 0
        counts: {pictures: 0, sounds: 0, unopened: 0, bytes: 0&}
        source: 0
        since: 0
        caps: 0
        accepted: false
        asked: -1
        askedAt: -100000000
        body: invalid
        partKind: 0
        partFlags: 0
        needKey: true
        keyAskedAt: -100000000
        channel: invalid
        held: invalid
        strong: false
        layer: 0
        heardAt: 0
        retryAt: 0
        Signal: WatchSignal
        Ask: WatchAsk
        Another: WatchAnother
        Release: WatchRelease
        Close: WatchClose
        Signalled: WatchSignalled
        ChannelReady: WatchChannelReady
        ChannelMessage: WatchChannelMessage
        ChannelClosed: WatchChannelClosed
        Wanted: WatchWanted
        Tick: WatchTick
        AskKey: WatchAskKey
        Rekeyed: WatchRekeyed
        Key: WatchKey
        Opened: WatchOpened
    }
    watch.Ask(sharer, room.net.Now())
    return watch
end function

sub WatchSignal(member as integer, signal as string, blind = false as boolean)
    if m.room = invalid then return
    message = {"type": "media_signal", sharer: m.sharer, kind: m.kind, "to": member, signal: signal}
    if blind then message.blind = true
    m.room.Send(message)
end sub

' Asks a member for the stream: the sharer, or a viewer it named.
sub WatchAsk(member as integer, now as integer)
    m.Release()
    blind = not m.room.Reachable(member)
    if blind and member <> m.sharer then
        m.Another(now, 1000)
        return
    end if
    m.state = "asking"
    m.source = member
    m.since = now
    m.caps = 0
    m.accepted = false
    m.asked = -1
    m.askedAt = -100000000
    m.body = invalid
    m.needKey = true
    m.keyAskedAt = -100000000
    m.Signal(member, "ask", blind)
end sub

' The next forwarder the sharer named, or the sharer again after `pause`.
sub WatchAnother(now as integer, pause as integer)
    if m.via.Count() > 0 then
        m.Ask(m.via.Shift(), now)
        return
    end if
    m.Release()
    m.state = "waiting"
    m.retryAt = now + pause
end sub

sub WatchRelease()
    channel = m.channel
    m.channel = invalid
    if channel <> invalid then channel.Close()
end sub

' Ends the watch for good.
sub WatchClose()
    if m.state = "stopped" then return
    if m.source > 0 and m.state <> "waiting" then m.Signal(m.source, "end")
    m.Release()
    m.state = "stopped"
end sub

' A signal about this stream from member `from`. `via` is whom a forward names.
sub WatchSignalled(from as integer, kind as string, via as object)
    if m.room = invalid then return
    now = m.room.net.Now()
    if kind = "ask" then
        m.Signal(from, "relay")
        return
    end if
    if from = m.sharer and kind = "forward" then
        ' The sharer's seats are full, or it moves this watch: the viewers to ask instead.
        m.via = []
        for each id in via
            if id <> m.room.me and id <> m.source then m.via.Push(id)
        end for
        if m.state = "live" or m.state = "joining" then m.Signal(m.source, "end")
        m.Another(now, 0)
        return
    end if
    if from <> m.source or m.state = "waiting" or m.state = "stopped" then return
    if kind = "accept" then
        if m.state <> "asking" then return
        ' The stream's channel to the source that accepted, once the connection is up.
        m.state = "joining"
        m.since = now
        m.room.Open(from, m.label, m)
    else if kind = "relay" then
        index = m.relays
        if index > 3 then index = 3
        m.relays = m.relays + 1
        m.Another(now, [10000, 20000, 40000, 60000][index])
    else if kind = "end" then
        m.Another(now, 1000)
    end if
end sub

' The channel asked of the room, or invalid where there will be none. The watch speaks
' first: a source sends nothing on a new channel until it hears a request, and this one is
' for the world layer.
sub WatchChannelReady(source as integer, channel as dynamic)
    if m.source <> source or m.state <> "joining" or m.channel <> invalid then
        if channel <> invalid then channel.Close()
        return
    end if
    if channel = invalid then
        m.Another(m.room.net.Now(), 1000)
        return
    end if
    m.channel = channel
    channel.handler = m
    channel.Say(Bytes("02050000"))
end sub

' The source closed the channel.
sub WatchChannelClosed(channel as object)
    if m.channel = invalid or m.room = invalid then return
    m.channel = invalid
    m.Another(m.room.net.Now(), 1000)
end sub

' The layer this watch wants: the full one in a codec a Roku plays, where the source can
' promise that, and otherwise the full one only until it turns out to be in another.
function WatchWanted() as integer
    if not m.full or m.strong or (m.caps and 1) = 0 then return 0
    if (m.caps and 16) <> 0 then return 2
    return 1
end function

sub WatchTick(now as integer)
    if m.state = "waiting" then
        if now >= m.retryAt then m.Ask(m.sharer, now)
        return
    end if
    if m.state = "asking" or m.state = "joining" then
        if now - m.since > 8000 then
            m.Signal(m.source, "end")
            m.Another(now, 1000)
            return
        end if
    else if m.state = "live" then
        if now - m.heardAt > 5000 then
            m.Signal(m.source, "end")
            m.Another(now, 0)
            return
        end if
    end if
    if m.channel = invalid or not m.accepted then return
    want = m.Wanted()
    if want <> m.asked and now - m.askedAt >= 300 then
        m.asked = want
        m.askedAt = now
        request = Bytes("02050000")
        request[3] = want
        m.channel.Say(request)
    end if
end sub

' A watch that lost its place asks its source for a keyframe, where the source takes asks.
sub WatchAskKey()
    now = m.room.net.Now()
    m.needKey = true
    if (m.caps and 64) = 0 or m.channel = invalid or now - m.keyAskedAt < 1000 then return
    m.keyAskedAt = now
    m.channel.Say(Bytes("020f0000"))
end sub

' The room's keys changed.
sub WatchRekeyed()
    held = m.held
    if held = invalid then return
    m.held = invalid
    m.Opened(held.kind, held.flags, held.body)
end sub

' The key that opens this stream under the room's key of that name, or invalid.
function WatchKey(name as string) as dynamic
    if name = "" then return invalid
    if not m.keys.DoesExist(name) then
        secret = m.room.secrets[name]
        if secret = invalid then return invalid
        m.keys[name] = MediaKey(secret, m.kind, m.sharer.ToStr())
        ' A key the room let go still opens what a sharer seals with it for a while.
        m.keyOrder.Push(name)
        if m.keyOrder.Count() > 8 then m.keys.Delete(m.keyOrder.Shift())
    end if
    return m.keys[name]
end function

' A message from the source: a word, or a part of the stream.
sub WatchChannelMessage(channel as object, message as dynamic, text as boolean)
    if text or m.channel = invalid then return
    size = message.Count()
    m.counts.bytes = m.counts.bytes + size
    m.heardAt = m.room.net.Now()
    if size < 3 then return
    if message[0] <> 2 then return
    kind = message[1]
    flags = message[2]
    if m.state = "joining" then
        m.state = "live"
        m.relays = 0
    end if
    if kind = 0 then
        m.accepted = true
        m.caps = 0
        if size > 3 then m.caps = message[3]
        return
    end if
    ' A forwarder letting go: its stream ended (1), or it only moved on.
    if kind = 8 and size = 4 then
        if message[3] = 1 then
            m.Close()
        else
            m.Another(m.heardAt, 0)
        end if
        return
    end if
    if kind < 1 or kind > 3 then return
    if (flags and 2) <> 0 then
        m.body = message.Slice(3)
        m.partKind = kind
        m.partFlags = flags
    else if m.body = invalid or kind <> m.partKind then
        m.body = invalid
        return
    else if m.body.Count() + size - 3 > 16777216 then
        m.body = invalid
        return
    else
        m.body.Append(message.Slice(3))
    end if
    if (flags and 4) = 0 then return
    body = m.body
    m.body = invalid
    m.Opened(kind, m.partFlags, body)
end sub

' A whole sealed body, opened with the key it names. A configuration's seal is checked. A
' picture's and a sound's are not: that is more arithmetic than a Roku has time for
' (crypto.brs), and what a wrong one could do is spoil the picture.
sub WatchOpened(kind as integer, flags as integer, body as object)
    key = m.Key(BodyKey(body))
    plain = invalid
    if key <> invalid then
        aad = Bytes("020000")
        aad[1] = kind
        aad[2] = flags and 9
        plain = OpenBody(key, aad, body, kind = 1)
    end if
    if plain = invalid then
        m.counts.unopened = m.counts.unopened + 1
        ' A configuration waits for its key. A picture is lost, and the next starts anew.
        if kind = 1 then
            m.held = {kind: kind, flags: flags, body: body}
        else if kind = 2 then
            m.AskKey()
        end if
        m.room.Repair()
        return
    end if
    layer = 0
    if (flags and 8) <> 0 then layer = 1
    if kind = 1 then
        text = plain.ToAsciiString()
        config = ParseJson(text)
        if not IsMap(config) then return
        if IsMap(config.video) then
            ' A full layer in a codec a Roku does not play, from a source that could not
            ' promise otherwise: the watch goes back to the small picture.
            if layer = 1 then
                m.strong = true
                if IsText(config.video.codec) then m.strong = Left(config.video.codec, 4) <> "avc1"
            end if
            m.layer = layer
        end if
        m.hears.WatchConfig(m, layer, config, text)
        return
    end if
    if plain.Count() <= 8 then return
    if kind = 3 then
        m.counts.sounds = m.counts.sounds + 1
        m.hears.WatchSound(m, {stamp: Float64LE(plain, 0), bytes: plain, at: 8})
        return
    end if
    if layer = 1 and m.strong then return
    keyed = (flags and 1) <> 0
    if m.needKey and not keyed then
        m.AskKey()
        return
    end if
    m.needKey = false
    m.counts.pictures = m.counts.pictures + 1
    m.hears.WatchPicture(m, {layer: layer, key: keyed, stamp: Float64LE(plain, 0), bytes: plain, at: 8})
end sub
