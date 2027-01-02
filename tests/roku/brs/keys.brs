' Does what tests/roku/keys.test.cjs asks of bytes.brs, crypto.brs, and keys.brs, one answer
' a line. Bytes go both ways as hexadecimal digits.

sub main(args as dynamic)
    input = ParseJson(ReadAsciiFile("pkg:/input.json"))
    curve = invalid
    if input.curve = true then curve = P256New()
    ' One key pair for each private key the test names, as a member has one for a whole room.
    known = {}
    for each job in input.jobs
        print "=> " + FormatJson({answer: Answer(curve, job, known)})
    end for
end sub

function Hex(bytes as dynamic) as dynamic
    if bytes = invalid then return invalid
    return LCase(bytes.ToHexString())
end function

function Answer(curve as object, job as object, known as object) as dynamic
    op = job.op
    if op = "sha256" then return Hex(Sha256(Bytes(job.data)))
    if op = "hmac256" then return Hex(Hmac256(Bytes(job.key), Bytes(job.data)))
    if op = "hmacsha1" then return Hex(HmacSha1(Bytes(job.key), Bytes(job.data)))
    if op = "hkdf" then return Hex(Hkdf(Bytes(job.secret), Bytes(job.salt), job.info))
    if op = "pbkdf2" then return Hex(Pbkdf2(Utf8(job.password), Utf8(job.salt), job.rounds))
    if op = "ctr" then return Hex(AesCtr(Bytes(job.key), job.counter, Bytes(job.data)))
    if op = "gcm" then return Hex(GcmOpen(Bytes(job.key), Bytes(job.iv), Bytes(job.aad), Bytes(job.sealed)))
    if op = "plain" then return Hex(GcmPlain(Bytes(job.key), Bytes(job.iv), Bytes(job.sealed)))
    if op = "random" then return Hex(RandomBytes(job.count))
    if op = "mediakey" then return Hex(MediaKey(Bytes(job.secret), job.kind, job.sharer))
    if op = "password" then
        keys = PasswordKeys(job.password, job.room)
        return {auth: keys.auth, kex: Hex(keys.kex)}
    end if
    if op = "identity" then
        identity = NewIdentity(curve, job.key)
        return {key: identity.key, pub: identity.pub}
    end if
    if op = "body" then
        body = Bytes(job.body)
        return {name: BodyKey(body), plain: Hex(OpenBody(Bytes(job.key), Bytes(job.aad), body, job.check))}
    end if
    if op = "box" then
        secrets = {}
        for each name in job.secrets
            secrets[name] = Bytes(job.secrets[name])
        end for
        if not known.DoesExist(job.key) then known[job.key] = NewIdentity(curve, job.key)
        identity = known[job.key]
        held = OpenBox(curve, identity, job.theirs, job.room, job.sender, job.receiver, Bytes(job.kex), secrets, job.text)
        if held = invalid then return invalid
        keys = {}
        for each name in held.keys
            keys[name] = Hex(held.keys[name])
        end for
        return {epoch: held.epoch, kex: Hex(held.kex), current: held.current, keys: keys}
    end if
    if op = "bytes" then return ByteAnswers(Bytes(job.data))
    return invalid
end function

' The byte helpers on eight bytes.
function ByteAnswers(b as object) as object
    out = CreateObject("roByteArray")
    PutU16(out, U16(b, 0))
    PutU24(out, U24(b, 2))
    PutU32(out, U32(b, 4))
    PutWord(out, Word(b, 4))
    PutWord(out, Xor(Word(b, 0), Word(b, 4)))
    url = ToBase64Url(b)
    return {
        u16: U16(b, 0).ToStr(),
        u24: U24(b, 2).ToStr(),
        u32: U32(b, 4).ToStr(),
        u32le: U32LE(b, 4).ToStr(),
        name: KeyName(U32LE(b, 0)),
        word: Word(b, 4).ToStr(),
        put: Hex(out),
        url: url,
        back: Hex(FromBase64Url(url)),
        same: Same(b, Bytes(Hex(b))),
        other: Same(b, Zeros(8)),
        joined: Hex(Join([b.Slice(0, 2), Zeros(1), Utf8("hi"), b.Slice(6)]))
    }
end function
