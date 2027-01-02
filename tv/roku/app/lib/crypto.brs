' What the app builds on the Roku's own SHA-256, HMAC, and AES: key derivation, and AES-GCM,
' which a Roku only has from OS 15.2 and without a way to pass the bytes our seals bind.

function Sha256(data as object) as object
    digest = CreateObject("roEVPDigest")
    digest.Setup("sha256")
    return Bytes(digest.Process(data))
end function

' MD5, only because TURN's long-term passes are keyed with it (RFC 8489).
function Md5(data as object) as object
    digest = CreateObject("roEVPDigest")
    digest.Setup("md5")
    return Bytes(digest.Process(data))
end function

function Hmac256(key as object, data as object) as object
    hmac = CreateObject("roHMAC")
    hmac.Setup("sha256", key)
    return hmac.Process(data)
end function

function HmacSha1(key as object, data as object) as object
    hmac = CreateObject("roHMAC")
    hmac.Setup("sha1", key)
    return hmac.Process(data)
end function

' HKDF-SHA256 for 32 bytes: one block of its expansion.
function Hkdf(secret as object, salt as object, info as string) as object
    last = Utf8(info)
    last.Push(1)
    return Hmac256(Hmac256(salt, secret), last)
end function

' PBKDF2 with HMAC-SHA256, for 32 bytes. Each round is the Roku's own HMAC, and the rounds
' are joined by exclusive or four bytes at a time, in whichever order the processor reads
' them: the order cancels out when they are written back.
function Pbkdf2(password as object, salt as object, rounds as integer) as object
    hmac = CreateObject("roHMAC")
    hmac.Setup("sha256", password)
    first = Join([salt, Bytes("00000001")])
    u = hmac.Process(first)
    a0 = u.GetSignedLong(0)
    a1 = u.GetSignedLong(1)
    a2 = u.GetSignedLong(2)
    a3 = u.GetSignedLong(3)
    a4 = u.GetSignedLong(4)
    a5 = u.GetSignedLong(5)
    a6 = u.GetSignedLong(6)
    a7 = u.GetSignedLong(7)
    for i = 2 to rounds
        u = hmac.Process(u)
        w = u.GetSignedLong(0)
        a0 = (a0 or w) - (a0 and w)
        w = u.GetSignedLong(1)
        a1 = (a1 or w) - (a1 and w)
        w = u.GetSignedLong(2)
        a2 = (a2 or w) - (a2 and w)
        w = u.GetSignedLong(3)
        a3 = (a3 or w) - (a3 and w)
        w = u.GetSignedLong(4)
        a4 = (a4 or w) - (a4 and w)
        w = u.GetSignedLong(5)
        a5 = (a5 or w) - (a5 and w)
        w = u.GetSignedLong(6)
        a6 = (a6 or w) - (a6 and w)
        w = u.GetSignedLong(7)
        a7 = (a7 or w) - (a7 and w)
    end for
    out = CreateObject("roByteArray")
    little = u.IsLittleEndianCPU()
    for each word in [a0, a1, a2, a3, a4, a5, a6, a7]
        four = CreateObject("roByteArray")
        PutWord(four, word)
        if little then
            out.Push(four[3])
            out.Push(four[2])
            out.Push(four[1])
            out.Push(four[0])
        else
            out.Append(four)
        end if
    end for
    return out
end function

' AES in counter mode, which is its own inverse: `data` under a 16- or 32-byte key from the
' counter block given as 32 hexadecimal digits. Invalid where the Roku won't do it.
function AesCtr(key as object, counter as string, data as object) as dynamic
    cipher = CreateObject("roEVPCipher")
    name = "aes-256-ctr"
    if key.Count() = 16 then name = "aes-128-ctr"
    if cipher.Setup(true, name, key.ToHexString(), counter, 0) <> 0 then return invalid
    if data.Count() = 0 then return CreateObject("roByteArray")
    return cipher.Process(data)
end function

' --- AES-GCM ------------------------------------------------------------------------------
'
' A body sealed with AES-GCM is its bytes in counter mode, counting from 2 after a 12-byte
' IV, then a 16-byte tag over the additional data and the sealed bytes. The counting is the
' Roku's. The tag is arithmetic in BrightScript, a few milliseconds for each 16 bytes, so
' only what is short is checked: a key box always, a stream never (GcmPlain).

' The plain bytes of `sealed` (with its tag), or invalid for one that fails its tag.
function GcmOpen(key as object, iv as object, aad as object, sealed as object) as dynamic
    size = sealed.Count() - 16
    if size < 0 or iv.Count() <> 12 then return invalid
    body = sealed.Slice(0, size)
    ' One pass gives the tag's mask (the block at count 1) and the plain bytes after it.
    out = AesCtr(key, iv.ToHexString() + "00000001", Join([Zeros(16), body]))
    h = AesCtr(key, String(32, "0"), Zeros(16))
    if out = invalid or h = invalid then return invalid
    tag = GcmHash(h, aad, body)
    for i = 0 to 3
        if Xor(tag[i], Word(out, i * 4)) <> Word(sealed, size + i * 4) then return invalid
    end for
    return out.Slice(16)
end function

' The plain bytes of `sealed` with its tag left unchecked.
function GcmPlain(key as object, iv as object, sealed as object) as dynamic
    size = sealed.Count() - 16
    if size < 0 or iv.Count() <> 12 then return invalid
    return AesCtr(key, iv.ToHexString() + "00000002", sealed.Slice(0, size))
end function

' GCM's hash of additional data and sealed bytes under `h`, as four 32-bit words.
function GcmHash(h as object, aad as object, body as object) as object
    lengths = CreateObject("roByteArray")
    PutU32(lengths, 0&)
    PutU32(lengths, aad.Count() * 8&)
    PutU32(lengths, 0&)
    PutU32(lengths, body.Count() * 8&)
    all = Join([aad, Zeros((16 - aad.Count() mod 16) mod 16), body, Zeros((16 - body.Count() mod 16) mod 16), lengths])
    key = [Word(h, 0), Word(h, 4), Word(h, 8), Word(h, 12)]
    bits = GcmBits()
    y = [0, 0, 0, 0]
    for at = 0 to all.Count() - 16 step 16
        for i = 0 to 3
            y[i] = Xor(y[i], Word(all, at + i * 4))
        end for
        y = GcmMultiply(y, key, bits)
    end for
    return y
end function

' Each bit of a word, the first of a block first.
function GcmBits() as object
    bits = [&h80000000]
    bit = &h40000000
    for i = 1 to 31
        bits.Push(bit)
        bit = bit \ 2
    end for
    return bits
end function

' The product of two blocks in GCM's field: for each bit of x, first to last, add y where it
' is set, then halve y, which wraps its last bit around to the field's polynomial.
function GcmMultiply(x as object, y as object, bits as object) as object
    z0 = 0
    z1 = 0
    z2 = 0
    z3 = 0
    v0 = y[0]
    v1 = y[1]
    v2 = y[2]
    v3 = y[3]
    for each word in x
        for each bit in bits
            if (word and bit) <> 0 then
                z0 = (z0 or v0) - (z0 and v0)
                z1 = (z1 or v1) - (z1 and v1)
                z2 = (z2 or v2) - (z2 and v2)
                z3 = (z3 or v3) - (z3 and v3)
            end if
            wraps = (v3 and 1) <> 0
            v3 = GcmHalf(v3, v2)
            v2 = GcmHalf(v2, v1)
            v1 = GcmHalf(v1, v0)
            v0 = GcmHalf(v0, 0)
            if wraps then v0 = (v0 or &hE1000000) - (v0 and &hE1000000)
        end for
    end for
    return [z0, z1, z2, z3]
end function

' A word moved one bit down, taking the last bit of the word above as its first.
function GcmHalf(word as integer, above as integer) as integer
    if word < 0 then
        word = ((word and &h7FFFFFFF) \ 2) or &h40000000
    else
        word = word \ 2
    end if
    if (above and 1) <> 0 then word = word or &h80000000
    return word
end function
