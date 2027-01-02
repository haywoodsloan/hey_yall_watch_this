' SCTP over DTLS (RFC 9260, RFC 8831) and the data channel protocol on it (RFC 8832), for an
' end that mostly receives. It never starts an association: a browser always sends INIT, and
' this end answers. It takes messages whole and in the order they were sent, and sends only
' small messages of its own.
'
' Nearly every packet is a piece of a stream, so that path is kept short: the next piece in
' order goes straight to its message, and an acknowledgement goes out for every second one
' or at the next tick (the owner calls Flush after the packets of one read), at once only
' where something is missing, came twice, or was given up.
'
' The other end counts the association as up only once it hears this end's COOKIE_ACK. That
' one packet can be lost or come late, and a browser handed this end's first message before
' it shows its page a channel that is open and then isn't. So every packet this end sends
' begins with a COOKIE_ACK until a packet comes that the other end could only send once up:
' one that doesn't begin with its COOKIE_ECHO.
'
' A packet's checksum is made for what this end sends and never checked on what comes in:
' DTLS has already vouched for every byte of it. The plain acknowledgement is the same packet
' each time but for one number, so its checksum is put together from four table lookups
' (SctpTables) and not worked out byte by byte.
'
' Its owner sends for it (SctpOut) and hears when the association is up (SctpUp), of a
' channel the other end opened (SctpHeard), and of the end (SctpDown). A channel's own
' `handler` hears its messages (ChannelMessage) and its end (ChannelClosed).
'
' Chunks: DATA 0, INIT 1, INIT_ACK 2, SACK 3, HEARTBEAT 4, HEARTBEAT_ACK 5, ABORT 6,
' SHUTDOWN 7, SHUTDOWN_ACK 8, COOKIE_ECHO 10, COOKIE_ACK 11, SHUTDOWN_COMPLETE 14,
' RECONFIG 130, FORWARD_TSN 192. Payload kinds: the channel protocol's own messages 50,
' text 51, binary 53, and their empty forms 56 and 57. Stream resets (RFC 6525): a request
' is parameter 13, its answer 16, and an answer says nothing to do 0, done 1, or later 6.
'
' A packet or message number is a whole number from 0 to 2^32 - 1 that wraps around, kept in
' a 64-bit integer.

' `client` says this end is DTLS's client, which gives the channels it opens even numbers.
function SctpNew(owner as object, client as boolean) as object
    first = 1
    if client then first = 0
    return {
        owner: owner
        state: "closed"
        channels: {}
        nextChannel: first
        pending: {}
        held: 0
        building: {}
        unacked: {}
        ordered: {}
        closing: []
        reset: invalid
        now: 0
        owed: 0
        urgent: false
        proven: false
        ack: invalid
        ackSum: 0
        port: 5000
        peerPort: 5000
        tag: 0&
        peerTag: 0&
        cookie: invalid
        nextTsn: 0&
        resets: 0&
        cum: 0&
        want: 0&
        heardReset: 0&
        tables: SctpTables()
        Packet: SctpPacket
        Receive: SctpReceive
        Flush: SctpFlush
        Init: SctpInit
        Data: SctpData
        Advance: SctpAdvance
        Piece: SctpPiece
        Skip: SctpSkip
        Sack: SctpSack
        Acked: SctpAcked
        Send: SctpSend
        Tick: SctpTick
        Ask: SctpAsk
        Message: SctpMessage
        Channel: SctpChannel
        Open: SctpOpen
        Shut: SctpShut
        Reconfigure: SctpReconfigure
        Asked: SctpAsked
        Answered: SctpAnswered
        Finish: SctpFinish
    }
end function

' --- Numbers and checksums ----------------------------------------------------------------

' Whether serial number a comes after b (RFC 1982).
function SctpAfter(a as longinteger, b as longinteger) as boolean
    if a = b then return false
    return (a - b + 4294967296&) mod 4294967296& < 2147483648&
end function

function SctpNext(a as longinteger) as longinteger
    return (a + 1&) mod 4294967296&
end function

' A random number from 0 to 2^32 - 1.
function SctpRandom() as longinteger
    return U32(RandomBytes(4), 0)
end function

' CRC-32C's tables, made once: `table` has one entry for each byte, and `at` has, for each
' of the four bytes of an acknowledgement's number, what that byte adds to the checksum of
' the 28-byte packet. A checksum is linear: two packets of one length differ in their
' checksums by what their differing bytes add.
function SctpTables() as object
    held = GetGlobalAA()
    if held.sctpTables <> invalid then return held.sctpTables
    table = CreateObject("roArray", 256, false)
    for n = 0 to 255
        c = n
        for k = 1 to 8
            if (c and 1) <> 0 then
                c = Xor(&h82F63B78, GcmHalf(c, 0))
            else
                c = GcmHalf(c, 0)
            end if
        end for
        table[n] = c
    end for
    at = []
    for place = 16 to 19
        adds = CreateObject("roArray", 256, false)
        for n = 0 to 255
            c = table[n]
            for k = place + 1 to 27
                entry = table[c and 255]
                down = c \ 256
                if c < 0 then down = ((c and &h7FFFFFFF) \ 256) or &h00800000
                c = (entry or down) - (entry and down)
            end for
            adds[n] = c
        end for
        at.Push(adds)
    end for
    held.sctpTables = {table: table, at: at}
    return held.sctpTables
end function

' CRC-32C of bytes, as a 32-bit word.
function SctpCrc(table as object, bytes as object) as integer
    c = -1
    for each byte in bytes
        low = (c and 255)
        index = (low or byte) - (low and byte)
        down = c \ 256
        if c < 0 then down = ((c and &h7FFFFFFF) \ 256) or &h00800000
        entry = table[index]
        c = (entry or down) - (entry and down)
    end for
    return -1 - c
end function

function SctpChunk(kind as integer, flags as integer, value as object) as object
    length = 4 + value.Count()
    out = CreateObject("roByteArray")
    out.Push(kind)
    out.Push(flags)
    PutU16(out, length)
    out.Append(value)
    out.Append(Zeros((4 - (length mod 4)) mod 4))
    return out
end function

function SctpParam(kind as integer, value as object) as object
    return SctpChunk(kind \ 256, kind mod 256, value)
end function

' --- Packets ------------------------------------------------------------------------------

' A packet of chunks for the other end, with its checksum.
function SctpPacket(chunks as object) as object
    out = CreateObject("roByteArray")
    PutU16(out, m.port)
    PutU16(out, m.peerPort)
    PutU32(out, m.peerTag)
    out.Append(Zeros(4))
    if m.state = "open" and not m.proven then out.Append(Bytes("0b000004"))
    for each chunk in chunks
        out.Append(chunk)
    end for
    sum = CreateObject("roByteArray")
    PutWord(sum, SctpCrc(m.tables.table, out))
    out[8] = sum[3]
    out[9] = sum[2]
    out[10] = sum[1]
    out[11] = sum[0]
    return out
end function

sub SctpReceive(packet as object, now as integer)
    size = packet.Count()
    if size < 16 then return
    m.now = now
    tag = U32(packet, 4)
    if not m.proven then
        if m.state = "open" and tag = m.tag and packet[12] <> 10 then m.proven = true
    end if
    offset = 12
    while offset + 4 <= size
        kind = packet[offset]
        length = packet[offset + 2] * 256 + packet[offset + 3]
        last = offset + length
        if length < 4 or last > size then return
        at = offset + 4
        offset = last + ((4 - (length mod 4)) mod 4)
        if kind = 0 then
            if tag <> m.tag or m.state <> "open" then return
            m.Data(packet[at - 3], packet, at, last)
        else if kind = 1 then
            if tag = 0 then m.Init(U16(packet, 0), packet.Slice(at, last))
            return
        else if tag <> m.tag then
            return
        else if kind = 10 then
            if m.state = "closed" then return
            if not Same(packet.Slice(at, last), m.cookie) then return
            up = m.state = "open"
            m.state = "open"
            if m.proven then
                m.owner.SctpOut(m.Packet([SctpChunk(11, 0, Bytes())]))
            else
                ' The packet brings its own COOKIE_ACK.
                m.owner.SctpOut(m.Packet([]))
            end if
            if not up then m.owner.SctpUp()
        else if m.state <> "open" then
            ' Nothing else counts before the association is up.
        else if kind = 3 then
            m.Acked(packet.Slice(at, last))
        else if kind = 4 then
            m.owner.SctpOut(m.Packet([SctpChunk(5, 0, packet.Slice(at, last))]))
        else if kind = 192 then
            if last - at >= 4 then m.Skip(U32(packet, at))
        else if kind = 130 then
            m.Reconfigure(packet.Slice(at, last))
        else if kind = 7 then
            m.owner.SctpOut(m.Packet([SctpChunk(8, 0, Bytes())]))
        else if kind = 6 or kind = 14 or kind = 8 then
            m.Finish(false)
            return
        end if
    end while
end sub

' Acknowledges what came, where it is time to: at once where something is missing or the
' other end should know now, and otherwise at every second piece. The tick sees to a piece
' that is left waiting.
sub SctpFlush()
    if m.urgent or m.held > 0 or m.owed >= 2 then m.Sack()
end sub

' The other end's INIT: answered the same way however often it comes.
sub SctpInit(port as integer, value as object)
    if value.Count() < 16 then return
    peerTag = U32(value, 0)
    if m.state = "closed" or peerTag <> m.peerTag then
        m.peerTag = peerTag
        m.peerPort = port
        m.tag = SctpRandom()
        if m.tag = 0 then m.tag = 1&
        m.cookie = RandomBytes(16)
        m.nextTsn = SctpRandom()
        m.resets = m.nextTsn
        m.want = U32(value, 12)
        m.cum = (m.want + 4294967295&) mod 4294967296&
        m.heardReset = m.cum
        m.state = "cookie"
        m.proven = false
        ' The plain acknowledgement, with no number yet, and its checksum.
        plain = CreateObject("roByteArray")
        PutU32(plain, 0&)
        PutU32(plain, 4194304&)
        PutU32(plain, 0&)
        m.ack = m.Packet([SctpChunk(3, 0, plain)])
        m.ackSum = m.ack[8] + m.ack[9] * 256 + m.ack[10] * 65536 + (m.ack[11] and 127) * 16777216
        if m.ack[11] >= 128 then m.ackSum = m.ackSum + &h80000000
    end if
    fixed = CreateObject("roByteArray")
    PutU32(fixed, m.tag)
    ' The window, 4 MB, then 1024 streams each way.
    PutU32(fixed, 4194304&)
    PutU16(fixed, 1024)
    PutU16(fixed, 1024)
    PutU32(fixed, m.nextTsn)
    ' The cookie, that messages may be given up (FORWARD_TSN), and the chunks this end takes
    ' besides the required ones.
    fixed.Append(SctpParam(7, m.cookie))
    fixed.Append(SctpParam(&hC000, Bytes()))
    fixed.Append(SctpParam(&h8008, Bytes("c082")))
    m.owner.SctpOut(m.Packet([SctpChunk(2, 0, fixed)]))
end sub

' One DATA chunk, in a packet from `at` to `last`. Chunks are taken in the order of their
' numbers, so the pieces of a message always arrive together.
sub SctpData(flags as integer, packet as object, at as integer, last as integer)
    if last - at < 12 then return
    tsn = U32(packet, at)
    m.owed = m.owed + 1
    if tsn = m.want and m.held = 0 then
        ' The usual case: the next one, with nothing waiting behind it.
        m.cum = tsn
        m.want = tsn + 1
        if m.want = 4294967296& then m.want = 0&
        m.Piece(flags, packet[at + 4] * 256 + packet[at + 5], U32(packet, at + 8), packet.Slice(at + 12, last))
        return
    end if
    ' One that came early, late, or twice: the other end should hear of it now.
    m.urgent = true
    if not SctpAfter(tsn, m.cum) then return
    name = tsn.ToStr()
    if m.pending.DoesExist(name) then return
    m.pending[name] = {flags: flags, stream: packet[at + 4] * 256 + packet[at + 5], kind: U32(packet, at + 8), bytes: packet.Slice(at + 12, last), tsn: tsn}
    m.held = m.held + 1
    m.Advance()
end sub

sub SctpAdvance()
    while m.held > 0
        name = m.want.ToStr()
        piece = m.pending[name]
        if piece = invalid then return
        m.pending.Delete(name)
        m.held = m.held - 1
        m.cum = m.want
        m.want = SctpNext(m.want)
        m.Piece(piece.flags, piece.stream, piece.kind, piece.bytes)
    end while
end sub

' A piece of a message, in its turn. Flags: the message's last piece 1, its first 2, and 4
' for a message that need not wait for the ones sent before it.
sub SctpPiece(flags as integer, stream as integer, kind as longinteger, piece as object)
    name = stream.ToStr()
    if (flags and 4) <> 0 then name = name + "u"
    if (flags and 2) <> 0 then
        if (flags and 1) <> 0 then
            m.building.Delete(name)
            m.Message(stream, kind, piece)
        else
            ' The piece is this end's own copy, and the rest are added to it.
            m.building[name] = piece
        end if
        return
    end if
    whole = m.building[name]
    if whole = invalid then return
    whole.Append(piece)
    if (flags and 1) = 0 then return
    m.building.Delete(name)
    m.Message(stream, kind, whole)
end sub

' The other end gave up on everything up to a number: what came of it is delivered where it
' is whole, and a message with a piece missing is dropped.
sub SctpSkip(upTo as longinteger)
    m.urgent = true
    while SctpAfter(upTo, m.cum)
        name = m.want.ToStr()
        piece = m.pending[name]
        m.cum = m.want
        m.want = SctpNext(m.want)
        if piece <> invalid then
            m.pending.Delete(name)
            m.held = m.held - 1
            m.Piece(piece.flags, piece.stream, piece.kind, piece.bytes)
        else
            m.building = {}
        end if
    end while
    m.Advance()
end sub

sub SctpSack()
    m.owed = 0
    m.urgent = false
    if m.held = 0 and m.proven then
        ' Nothing is missing: the plain acknowledgement, with its number and checksum put in.
        cum = m.cum
        a% = cum \ 16777216&
        b% = (cum \ 65536&) mod 256&
        c% = (cum \ 256&) mod 256&
        d% = cum mod 256&
        packet = m.ack
        packet[16] = a%
        packet[17] = b%
        packet[18] = c%
        packet[19] = d%
        adds = m.tables.at
        sum = m.ackSum
        add = adds[0][a%]
        sum = (sum or add) - (sum and add)
        add = adds[1][b%]
        sum = (sum or add) - (sum and add)
        add = adds[2][c%]
        sum = (sum or add) - (sum and add)
        add = adds[3][d%]
        sum = (sum or add) - (sum and add)
        top = (sum and &h7F000000) \ 16777216
        if sum < 0 then top = top + 128
        packet[8] = sum and 255
        packet[9] = (sum and &hFF00) \ 256
        packet[10] = (sum and &hFF0000) \ 65536
        packet[11] = top
        m.owner.SctpOut(packet)
        return
    end if
    offsets = []
    for each name in m.pending
        offset = (m.pending[name].tsn - m.cum + 4294967296&) mod 4294967296&
        if offset < 65535 then offsets.Push(offset)
    end for
    offsets.Sort()
    gaps = []
    for each offset in offsets
        count = gaps.Count()
        if count > 0 and gaps[count - 1][1] + 1 = offset then
            gaps[count - 1][1] = offset
        else
            gaps.Push([offset, offset])
        end if
    end for
    value = CreateObject("roByteArray")
    PutU32(value, m.cum)
    PutU32(value, 4194304&)
    PutU16(value, gaps.Count())
    PutU16(value, 0)
    for each gap in gaps
        first% = gap[0]
        last% = gap[1]
        PutU16(value, first%)
        PutU16(value, last%)
    end for
    m.owner.SctpOut(m.Packet([SctpChunk(3, 0, value)]))
end sub

' The other end's acknowledgement of what this end sent.
sub SctpAcked(value as object)
    if value.Count() < 12 then return
    cum = U32(value, 0)
    gaps = U16(value, 8)
    gone = []
    for each name in m.unacked
        if not SctpAfter(m.unacked[name].tsn, cum) then gone.Push(name)
    end for
    for each name in gone
        m.unacked.Delete(name)
    end for
    i = 0
    while i < gaps and 16 + i * 4 <= value.Count()
        for at = U16(value, 12 + i * 4) to U16(value, 14 + i * 4)
            number = (cum + at) mod 4294967296&
            m.unacked.Delete(number.ToStr())
        end for
        i = i + 1
    end while
end sub

' A message for the other end on a stream, in pieces where it is long.
sub SctpSend(stream as integer, kind as integer, bytes as object, unordered as boolean)
    number = 0
    name = stream.ToStr()
    if not unordered then
        if m.ordered.DoesExist(name) then number = m.ordered[name]
        m.ordered[name] = (number + 1) mod 65536
    end if
    size = bytes.Count()
    start = 0
    while start = 0 or start < size
        last = start + 1100
        if last > size then last = size
        flags = 0
        if start = 0 then flags = 2
        if last = size then flags = flags + 1
        if unordered then flags = flags + 4
        value = CreateObject("roByteArray")
        PutU32(value, m.nextTsn)
        PutU16(value, stream)
        PutU16(value, number)
        PutU32(value, kind)
        value.Append(bytes.Slice(start, last))
        packet = m.Packet([SctpChunk(0, flags, value)])
        m.unacked[m.nextTsn.ToStr()] = {tsn: m.nextTsn, packet: packet, at: m.now}
        m.nextTsn = SctpNext(m.nextTsn)
        m.owner.SctpOut(packet)
        start = start + 1100
    end while
end sub

sub SctpTick(now as integer)
    m.now = now
    if m.state <> "open" then return
    if m.owed > 0 or m.urgent then m.Sack()
    for each name in m.unacked
        sent = m.unacked[name]
        if now - sent.at >= 1000 then
            sent.at = now
            m.owner.SctpOut(sent.packet)
        end if
    end for
    if m.reset <> invalid then
        if now - m.reset.at >= 1000 then m.Ask()
    else if m.closing.Count() > 0 then
        m.reset = {number: m.resets, streams: m.closing, at: now}
        m.closing = []
        m.resets = SctpNext(m.resets)
        m.Ask()
    end if
end sub

' Asks the other end to take this end's side of the closing streams as ended.
sub SctpAsk()
    m.reset.at = m.now
    value = CreateObject("roByteArray")
    PutU32(value, m.reset.number)
    PutU32(value, m.heardReset)
    PutU32(value, (m.nextTsn + 4294967295&) mod 4294967296&)
    for each stream in m.reset.streams
        PutU16(value, stream)
    end for
    m.owner.SctpOut(m.Packet([SctpChunk(130, 0, SctpParam(13, value))]))
end sub

' A whole message from the other end.
sub SctpMessage(stream as integer, kind as longinteger, body as object)
    if kind = 50 then
        ' The channel protocol: the other end opens a channel, and this end says it heard.
        if body.Count() < 12 then return
        if body[0] <> 3 then return
        size = U16(body, 8)
        if 12 + size > body.Count() then return
        channel = m.Channel(stream, body.Slice(12, 12 + size).ToAsciiString(), body[1] < 128)
        m.Send(stream, 50, Bytes("02"), false)
        m.owner.SctpHeard(channel)
        return
    end if
    channel = m.channels[stream.ToStr()]
    if channel = invalid then return
    if channel.handler = invalid then return
    if kind = 51 then
        channel.handler.ChannelMessage(channel, body.ToAsciiString(), true)
    else if kind = 56 then
        channel.handler.ChannelMessage(channel, "", true)
    else if kind = 53 then
        channel.handler.ChannelMessage(channel, body, false)
    else if kind = 57 then
        channel.handler.ChannelMessage(channel, Bytes(), false)
    end if
end sub

' A channel: `Say` sends text or bytes on it, and `Close` ends it.
function SctpChannel(stream as integer, label as string, ordered as boolean) as object
    channel = {
        id: stream
        label: label
        ordered: ordered
        open: true
        handler: invalid
        sctp: m
        Say: ChannelSay
        Close: ChannelClose
    }
    m.channels[stream.ToStr()] = channel
    return channel
end function

' Sends a message on a channel: a string as text, a byte array as bytes. False where the
' channel is no longer open.
function ChannelSay(message as dynamic) as boolean
    if not m.open or m.sctp = invalid then return false
    if m.sctp.state <> "open" then return false
    text = type(message) <> "roByteArray"
    body = message
    if text then body = Utf8(message)
    kind = 53
    if text then kind = 51
    if body.Count() = 0 then
        ' An empty message has a kind of its own and carries one byte.
        kind = kind + 4
        if text then kind = 56
        body = Zeros(1)
    end if
    m.sctp.Send(m.id, kind, body, not m.ordered)
    return true
end function

sub ChannelClose()
    if m.sctp <> invalid then m.sctp.Shut(m, false)
end sub

' A channel this end opens: usable at once, as a browser's is.
function SctpOpen(label as string, ordered = true as boolean) as object
    stream = m.nextChannel
    m.nextChannel = m.nextChannel + 2
    head = Bytes("03")
    if ordered then
        head.Push(0)
    else
        head.Push(&h80)
    end if
    head.Append(Zeros(6))
    PutU16(head, Len(label))
    head.Append(Zeros(2))
    head.Append(Utf8(label))
    m.Send(stream, 50, head, false)
    return m.Channel(stream, label, ordered)
end function

' Closing a channel ends this end's side of its stream, and the other end does the same.
' `told` says the other end closed it.
sub SctpShut(channel as object, told as boolean)
    if not channel.open then return
    channel.open = false
    name = channel.id.ToStr()
    m.channels.Delete(name)
    m.ordered.Delete(name)
    if m.state = "open" then m.closing.Push(channel.id)
    handler = channel.handler
    channel.handler = invalid
    channel.sctp = invalid
    if told and handler <> invalid then handler.ChannelClosed(channel)
end sub

sub SctpReconfigure(value as object)
    offset = 0
    size = value.Count()
    while offset + 4 <= size
        kind = U16(value, offset)
        length = U16(value, offset + 2)
        if length < 4 or offset + length > size then return
        if kind = 13 and length >= 16 then
            m.Asked(value.Slice(offset + 4, offset + length))
        else if kind = 16 and length >= 12 then
            m.Answered(U32(value, offset + 4), U32(value, offset + 8))
        end if
        offset = offset + length + ((4 - (length mod 4)) mod 4)
    end while
end sub

' The other end closes streams. While something it sent on them has yet to come, the answer
' is "later", and it asks again.
sub SctpAsked(value as object)
    number = U32(value, 0)
    early = SctpAfter(U32(value, 8), m.cum)
    answer = CreateObject("roByteArray")
    PutU32(answer, number)
    if early then
        PutU32(answer, 6&)
    else
        PutU32(answer, 1&)
    end if
    m.owner.SctpOut(m.Packet([SctpChunk(130, 0, SctpParam(16, answer))]))
    if early then return
    m.heardReset = number
    at = 12
    while at + 2 <= value.Count()
        channel = m.channels[U16(value, at).ToStr()]
        if channel <> invalid then m.Shut(channel, true)
        at = at + 2
    end while
end sub

' The other end's answer to this end's request. A "later" is asked again, as a new request.
sub SctpAnswered(number as longinteger, result as longinteger)
    if m.reset = invalid then return
    if number <> m.reset.number then return
    if result = 6 then
        m.reset.number = m.resets
        m.resets = SctpNext(m.resets)
    else
        m.reset = invalid
    end if
end sub

' The end of the association. `tell` says so to the other end, which closes its channels.
sub SctpFinish(tell as boolean)
    if m.state = "gone" then return
    if tell and m.state = "open" then m.owner.SctpOut(m.Packet([SctpChunk(6, 0, Bytes())]))
    m.state = "gone"
    channels = m.channels
    m.channels = {}
    for each name in channels
        channel = channels[name]
        channel.open = false
        handler = channel.handler
        channel.handler = invalid
        channel.sctp = invalid
        if handler <> invalid then handler.ChannelClosed(channel)
    end for
    m.owner.SctpDown()
end sub
