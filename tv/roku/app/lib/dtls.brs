' DTLS 1.2 (RFC 6347), the client's side only, as a browser's WebRTC needs it: an ECDHE
' exchange on P-256, certificates on both sides checked against the descriptions'
' fingerprints, and the one cipher suite a Roku has every part of built in: AES-128-CBC with
' HMAC-SHA1 (&hC009).
'
' Its owner sends for it (DtlsOut) and hears of the handshake's end (DtlsUp), of data
' (DtlsIn), and of the end (DtlsDown).
'
' Records: CHANGE 20, ALERT 21, HANDSHAKE 22, DATA 23. Handshake messages: CLIENT_HELLO 1,
' SERVER_HELLO 2, HELLO_VERIFY 3, CERTIFICATE 11, SERVER_KEYS 12, CERTIFICATE_REQUEST 13,
' HELLO_DONE 14, CERTIFICATE_VERIFY 15, CLIENT_KEYS 16, FINISHED 20.

' `identity` is this end's key and certificate (CertNew), `fingerprint` the other end's as
' its description gives it, and `spare` what this handshake uses up (CertSpare).
function DtlsNew(owner as object, curve as object, identity as object, fingerprint as string, spare as object) as object
    return {
        owner: owner
        curve: curve
        identity: identity
        fingerprint: LCase(fingerprint.Replace(":", ""))
        spare: spare
        state: "new"
        epoch: 0
        sent: [0, 0]
        nextOut: 0
        nextIn: 0
        partial: {}
        transcript: CreateObject("roByteArray")
        zeros: Zeros(8)
        padding: DtlsPadding()
        flight: []
        flightAt: 0
        retry: 500
        random: RandomBytes(32)
        cookie: CreateObject("roByteArray")
        keys: invalid
        suite: 0
        asked: false
        extended: false
        peerCert: invalid
        peerPoint: invalid
        serverRandom: invalid
        master: invalid
        Message: DtlsMessage
        Hello: DtlsHello
        Start: DtlsStart
        Record: DtlsRecord
        Fly: DtlsFly
        Again: DtlsAgain
        Tick: DtlsTick
        Seal: DtlsSeal
        Unseal: DtlsUnseal
        Receive: DtlsReceive
        Pieces: DtlsPieces
        Fail: DtlsFail
        Finish: DtlsFinish
        Handle: DtlsHandle
        Answer: DtlsAnswer
        Write: DtlsWrite
        Close: DtlsClose
    }
end function

' TLS 1.2's PRF with SHA-256.
function DtlsPrf(secret as object, label as string, seed as object, size as integer) as object
    hmac = CreateObject("roHMAC")
    hmac.Setup("sha256", secret)
    all = Join([Utf8(label), seed])
    a = all
    out = CreateObject("roByteArray")
    while out.Count() < size
        a = hmac.Process(a)
        out.Append(hmac.Process(Join([a, all])))
    end while
    return out.Slice(0, size)
end function

' A handshake message with this end's next number, whole.
function DtlsMessage(kind as integer, body as object) as object
    whole = CreateObject("roByteArray")
    whole.Push(kind)
    PutU24(whole, body.Count())
    PutU16(whole, m.nextOut)
    PutU24(whole, 0)
    PutU24(whole, body.Count())
    whole.Append(body)
    m.nextOut = m.nextOut + 1
    m.transcript.Append(whole)
    return whole
end function

function DtlsHello() as object
    body = Bytes("fefd")
    body.Append(m.random)
    body.Push(0)
    body.Push(m.cookie.Count())
    body.Append(m.cookie)
    ' One cipher suite, and no compression.
    body.Append(Bytes("0002c0090100"))
    ' Extensions: the curve P-256, its points uncompressed, ECDSA with SHA-256, the extended
    ' master secret, no renegotiation, and one SRTP profile, so a browser that bundles audio
    ' with the data finds the handshake complete. Nothing is ever sent with that one.
    extensions = Bytes("000a000400020017" + "000b00020100" + "000d000400020403" + "00170000" + "ff01000100" + "000e00050002000100")
    PutU16(body, extensions.Count())
    body.Append(extensions)
    return m.Message(1, body)
end function

sub DtlsStart(now as integer)
    m.state = "hello"
    m.Fly([{kind: 22, epoch: 0, body: m.Hello()}], now)
end sub

' One record around a body, sealed where its epoch is.
function DtlsRecord(kind as integer, epoch as integer, body as object) as object
    count = m.sent[epoch]
    m.sent[epoch] = count + 1
    number = CreateObject("roByteArray")
    number.Push(0)
    number.Push(epoch)
    number.Push(0)
    number.Push(0)
    number.Push(count \ 16777216)
    number.Push((count \ 65536) mod 256)
    number.Push((count \ 256) mod 256)
    number.Push(count mod 256)
    inside = body
    if epoch > 0 then inside = m.Seal(kind, number, body)
    size = inside.Count()
    out = CreateObject("roByteArray")
    out.Push(kind)
    out.Push(&hFE)
    out.Push(&hFD)
    out.Append(number)
    out.Push(size \ 256)
    out.Push(size mod 256)
    out.Append(inside)
    return out
end function

' Sends a flight, and keeps it to send again until the other end's next one comes.
sub DtlsFly(flight as object, now as integer)
    m.flight = flight
    m.retry = 500
    m.Again(now)
end sub

sub DtlsAgain(now as integer)
    m.flightAt = now
    datagram = CreateObject("roByteArray")
    for each part in m.flight
        record = m.Record(part.kind, part.epoch, part.body)
        if datagram.Count() > 0 and datagram.Count() + record.Count() > 1200 then
            m.owner.DtlsOut(datagram)
            datagram = CreateObject("roByteArray")
        end if
        datagram.Append(record)
    end for
    if datagram.Count() > 0 then m.owner.DtlsOut(datagram)
end sub

sub DtlsTick(now as integer)
    if m.flight.Count() > 0 and now - m.flightAt >= m.retry then
        m.retry = m.retry * 2
        if m.retry > 4000 then m.retry = 4000
        m.Again(now)
    end if
end sub

' What a record's MAC covers before its contents: its number, kind, version, and length.
function DtlsHeader(kind as integer, number as object, size as integer) as object
    out = CreateObject("roByteArray")
    out.Append(number)
    out.Push(kind)
    out.Push(&hFE)
    out.Push(&hFD)
    out.Push(size \ 256)
    out.Push(size mod 256)
    return out
end function

' The padding that ends a record's contents, for each length it can have: so many bytes, each
' saying how many come before the last. As bytes to add, and as digits to compare.
function DtlsPadding() as object
    held = GetGlobalAA()
    if held.dtlsPadding = invalid then
        ends = [invalid]
        digits = [""]
        for pad = 1 to 16
            text = String(pad, Right("0" + StrI(pad - 1, 16), 2))
            ends.Push(Bytes(text))
            digits.Push(UCase(text))
        end for
        held.dtlsPadding = {bytes: ends, digits: digits}
    end if
    return held.dtlsPadding
end function

' A record's sealed form: an IV, then the contents, their MAC, and padding, in AES-CBC.
'
' The cipher is set up once with an IV of zeros and given one block more at the front, the
' record's number. What comes out for that block is the record's IV: new for each record,
' and nothing an onlooker could guess.
function DtlsSeal(kind as integer, number as object, plain as object) as object
    covered = DtlsHeader(kind, number, plain.Count())
    covered.Append(plain)
    inside = CreateObject("roByteArray")
    inside.Append(number)
    inside.Append(m.zeros)
    inside.Append(plain)
    inside.Append(m.keys.macOut.Process(covered))
    inside.Append(m.padding.bytes[16 - ((plain.Count() + 20) mod 16)])
    return m.keys.cipherOut.Process(inside)
end function

' A sealed record's contents, or invalid where its padding or its MAC is wrong.
function DtlsUnseal(kind as integer, number as object, body as object) as dynamic
    size = body.Count()
    if size < 48 or size mod 16 <> 0 then return invalid
    all = m.keys.cipherIn.Process(body)
    if all = invalid then return invalid
    if all.Count() <> size then return invalid
    pad = all[size - 1] + 1
    last = size - pad - 20
    if pad > 16 or last < 16 then return invalid
    if all.Slice(size - pad).ToHexString() <> m.padding.digits[pad] then return invalid
    plain = all.Slice(16, last)
    covered = DtlsHeader(kind, number, last - 16)
    covered.Append(plain)
    if m.keys.macIn.Process(covered).ToHexString() <> all.Slice(last, last + 20).ToHexString() then return invalid
    return plain
end function

sub DtlsReceive(datagram as object, now as integer)
    offset = 0
    size = datagram.Count()
    while offset + 13 <= size and m.state <> "closed"
        kind = datagram[offset]
        epoch = datagram[offset + 3] * 256 + datagram[offset + 4]
        last = offset + 13 + datagram[offset + 11] * 256 + datagram[offset + 12]
        if last > size then return
        body = datagram.Slice(offset + 13, last)
        if epoch = 1 and m.keys <> invalid then
            body = m.Unseal(kind, datagram.Slice(offset + 3, offset + 11), body)
        else if epoch <> 0 then
            body = invalid
        end if
        offset = last
        if body <> invalid then
            if kind = 22 then
                m.Pieces(body, now)
            else if kind = 23 and epoch = 1 and m.state = "open" then
                m.owner.DtlsIn(body)
            else if kind = 21 and body.Count() >= 2 then
                if body[0] = 2 or body[1] = 0 then m.Finish()
            end if
        end if
    end while
end sub

' Handshake messages, whole or in pieces, taken in the order of their numbers. A piece is
' taken where it carries on from what is held. One that comes early is dropped, and the other
' end sends its flight again.
sub DtlsPieces(body as object, now as integer)
    offset = 0
    while offset + 12 <= body.Count()
        kind = body[offset]
        length = U24(body, offset + 1)
        number = U16(body, offset + 4)
        start = U24(body, offset + 6)
        size = U24(body, offset + 9)
        if offset + 12 + size > body.Count() or start + size > length then return
        piece = body.Slice(offset + 12, offset + 12 + size)
        offset = offset + 12 + size
        if number < m.nextIn then
            ' The other end is sending an earlier flight again: it missed this end's answer.
            if m.flight.Count() > 0 and now - m.flightAt >= 250 then m.Again(now)
        else
            name = number.ToStr()
            if not m.partial.DoesExist(name) then
                m.partial[name] = {kind: kind, length: length, data: CreateObject("roByteArray")}
            end if
            held = m.partial[name]
            have = held.data.Count()
            if start <= have and start + size > have then held.data.Append(piece.Slice(have - start))
        end if
    end while
    while m.state <> "closed"
        name = m.nextIn.ToStr()
        held = m.partial[name]
        if held = invalid then return
        if held.data.Count() < held.length then return
        m.partial.Delete(name)
        whole = CreateObject("roByteArray")
        whole.Push(held.kind)
        PutU24(whole, held.length)
        PutU16(whole, m.nextIn)
        PutU24(whole, 0)
        PutU24(whole, held.length)
        whole.Append(held.data)
        m.nextIn = m.nextIn + 1
        m.Handle(held.kind, held.data, whole, now)
    end while
end sub

sub DtlsFail()
    if m.state = "closed" then return
    ' A fatal handshake_failure, in the clear or sealed as the moment has it.
    epoch = 0
    if m.keys <> invalid and m.epoch > 0 then epoch = 1
    m.owner.DtlsOut(m.Record(21, epoch, Bytes("0228")))
    m.Finish()
end sub

sub DtlsFinish()
    if m.state = "closed" then return
    m.state = "closed"
    m.flight = []
    m.owner.DtlsDown()
end sub

sub DtlsHandle(kind as integer, body as object, whole as object, now as integer)
    if kind = 3 and m.state = "hello" then
        ' The server wants its cookie back. Neither hello so far counts toward the hashes.
        if body.Count() < 3 then return
        m.cookie = body.Slice(3, 3 + body[2])
        m.transcript = CreateObject("roByteArray")
        m.Fly([{kind: 22, epoch: 0, body: m.Hello()}], now)
        return
    end if
    if kind = 20 then
        if m.state <> "wait-finished" then return
        expected = DtlsPrf(m.master, "server finished", Sha256(m.transcript), 12)
        if not Same(expected, body) then
            m.Fail()
            return
        end if
        m.flight = []
        m.state = "open"
        m.owner.DtlsUp()
        return
    end if
    m.transcript.Append(whole)
    if kind = 2 and m.state = "hello" then
        if body.Count() < 38 then
            m.Fail()
            return
        end if
        m.serverRandom = body.Slice(2, 34)
        offset = 35 + body[34]
        if offset + 3 <= body.Count() then m.suite = U16(body, offset)
        if m.suite <> &hC009 then
            m.Fail()
            return
        end if
        offset = offset + 3
        if offset + 2 <= body.Count() then
            last = offset + 2 + U16(body, offset)
            offset = offset + 2
            while offset + 4 <= last and offset + 4 <= body.Count()
                if U16(body, offset) = &h0017 then m.extended = true
                offset = offset + 4 + U16(body, offset + 2)
            end while
        end if
        m.state = "wait-done"
    else if kind = 11 and m.state = "wait-done" then
        size = 0
        if body.Count() >= 6 then size = U24(body, 3)
        if size = 0 or 6 + size > body.Count() then
            m.Fail()
            return
        end if
        m.peerCert = body.Slice(6, 6 + size)
        if LCase(Sha256(m.peerCert).ToHexString()) <> m.fingerprint then m.Fail()
    else if kind = 12 and m.state = "wait-done" then
        ' The server's half of the exchange, signed with its certificate's key.
        size = 0
        if m.peerCert <> invalid and body.Count() >= 8 then size = 4 + body[3]
        if size = 0 or size + 4 > body.Count() then
            m.Fail()
            return
        end if
        if body[0] <> 3 or U16(body, 1) <> &h0017 or U16(body, size) <> &h0403 then
            m.Fail()
            return
        end if
        last = size + 4 + U16(body, size + 2)
        if last > body.Count() then
            m.Fail()
            return
        end if
        m.peerPoint = body.Slice(4, size)
        signature = body.Slice(size + 4, last)
        signed = Join([m.random, m.serverRandom, body.Slice(0, size)])
        if not CertVerify(m.curve, m.peerCert, signed, signature) then m.Fail()
    else if kind = 13 and m.state = "wait-done" then
        m.asked = true
    else if kind = 14 and m.state = "wait-done" then
        if m.peerPoint = invalid then
            m.Fail()
            return
        end if
        m.Answer(now)
    end if
end sub

' The client's second flight: its certificate, its half of the exchange, proof that it holds
' the certificate's key, and the first sealed message.
sub DtlsAnswer(now as integer)
    shared = invalid
    if m.peerPoint.Count() = 65 then
        if m.peerPoint[0] = 4 then shared = P256Shared(m.curve, m.spare.key, LCase(m.peerPoint.Slice(1).ToHexString()))
    end if
    if shared = invalid then
        m.Fail()
        return
    end if
    flight = []
    cert = m.identity.cert
    if m.asked then
        body = CreateObject("roByteArray")
        PutU24(body, cert.Count() + 3)
        PutU24(body, cert.Count())
        body.Append(cert)
        flight.Push({kind: 22, epoch: 0, body: m.Message(11, body)})
    end if
    body = CreateObject("roByteArray")
    body.Push(65)
    body.Append(m.spare.point)
    flight.Push({kind: 22, epoch: 0, body: m.Message(16, body)})
    if m.extended then
        m.master = DtlsPrf(Bytes(shared), "extended master secret", Sha256(m.transcript), 48)
    else
        m.master = DtlsPrf(Bytes(shared), "master secret", Join([m.random, m.serverRandom]), 48)
    end if
    ' The keys: each end's for its MACs, then each end's for its cipher.
    block = DtlsPrf(m.master, "key expansion", Join([m.serverRandom, m.random]), 72)
    keys = {
        macOut: CreateObject("roHMAC")
        macIn: CreateObject("roHMAC")
        cipherOut: CreateObject("roEVPCipher")
        cipherIn: CreateObject("roEVPCipher")
    }
    keys.macOut.Setup("sha1", block.Slice(0, 20))
    keys.macIn.Setup("sha1", block.Slice(20, 40))
    zero = String(32, "0")
    keys.cipherOut.Setup(true, "aes-128-cbc", block.Slice(40, 56).ToHexString(), zero, 0)
    keys.cipherIn.Setup(false, "aes-128-cbc", block.Slice(56, 72).ToHexString(), zero, 0)
    m.keys = keys
    if m.asked then
        signature = CertSign(m.curve, m.identity.key, m.transcript, m.spare.nonce)
        body = Bytes("0403")
        PutU16(body, signature.Count())
        body.Append(signature)
        flight.Push({kind: 22, epoch: 0, body: m.Message(15, body)})
    end if
    flight.Push({kind: 20, epoch: 0, body: Bytes("01")})
    proof = DtlsPrf(m.master, "client finished", Sha256(m.transcript), 12)
    flight.Push({kind: 22, epoch: 1, body: m.Message(20, proof)})
    m.epoch = 1
    m.state = "wait-finished"
    m.Fly(flight, now)
end sub

' Application data for the other end, once the handshake is done.
sub DtlsWrite(bytes as object)
    if m.state <> "open" then return
    ' A record's number has to stay one a 32-bit integer holds: some weeks of sending.
    if m.sent[1] > &h7FFFFF00 then
        m.Close()
        return
    end if
    m.owner.DtlsOut(m.Record(23, 1, bytes))
end sub

sub DtlsClose()
    if m.state = "open" then m.owner.DtlsOut(m.Record(21, 1, Bytes("0100")))
    m.Finish()
end sub
