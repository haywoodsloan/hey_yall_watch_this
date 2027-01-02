' P-256 arithmetic, which a Roku has no component for: the room's key exchange (keys.brs) and
' DTLS's (dtls.brs), and the ECDSA that signs and checks a handshake.
'
' A number is an array of ten 28-bit limbs, least first, each a 64-bit integer, so that a
' column of twenty products adds up without overflowing. A number in a field is kept in
' Montgomery form: times 2^280, modulo the field's prime. The multiplications themselves are
' in field.brs, which tools/field.mjs writes.
'
' Nothing here takes the same time for every key. A Roku's keys last one evening in a room.

' --- Numbers -----------------------------------------------------------------------------

' A number from up to 70 hexadecimal digits, most significant first.
function BigFromHex(hex as string) as object
    hex = Right(String(70, "0") + hex, 70)
    out = CreateObject("roArray", 10, false)
    for i = 0 to 9
        limb& = Val(Mid(hex, 64 - 7 * i, 7), 16)
        out[i] = limb&
    end for
    return out
end function

' A number below 2^256 as 64 hexadecimal digits.
function BigToHex(a as object) as string
    text = ""
    for i = 9 to 0 step -1
        limb% = a[i]
        text = text + Right("000000" + StrI(limb%, 16), 7)
    end for
    return LCase(Right(text, 64))
end function

function BigIsZero(a as object) as boolean
    for i = 0 to 9
        if a[i] <> 0 then return false
    end for
    return true
end function

' -1, 0, or 1 as a is below, equal to, or above b.
function BigCmp(a as object, b as object) as integer
    for i = 9 to 0 step -1
        if a[i] < b[i] then return -1
        if a[i] > b[i] then return 1
    end for
    return 0
end function

' a - b, for a not below b.
function BigSub(a as object, b as object) as object
    out = CreateObject("roArray", 10, false)
    borrow& = 0&
    for i = 0 to 9
        limb& = a[i] - b[i] - borrow&
        borrow& = 0&
        if limb& < 0 then
            limb& = limb& + 268435456&
            borrow& = 1&
        end if
        out[i] = limb&
    end for
    return out
end function

' a + b modulo n, for a and b below n.
function BigAddMod(a as object, b as object, n as object) as object
    out = CreateObject("roArray", 10, false)
    carry& = 0&
    for i = 0 to 9
        carry& = carry& + a[i] + b[i]
        out[i] = carry& mod 268435456&
        carry& = carry& \ 268435456&
    end for
    if BigCmp(out, n) >= 0 then return BigSub(out, n)
    return out
end function

' --- A field ------------------------------------------------------------------------------
'
' A field is FieldP() or FieldOrder() of field.brs. Its `mul` and `sqr` take numbers below
' 2^262 and give one below 1.01 times the modulus, which is not always below the modulus.
' Only MontCanon gives the one number that stands for all that are equal in the field.

function MontCanon(f as object, a as object) as object
    while BigCmp(a, f.n) >= 0
        a = BigSub(a, f.n)
    end while
    return a
end function

function MontIn(f as object, a as object) as object
    return f.mul(a, f.r2)
end function

function MontOut(f as object, a as object) as object
    return MontCanon(f, f.mul(a, f.plain))
end function

' Whether a number is the field's zero: out of Montgomery form it is 0 or the modulus.
function MontIsZero(f as object, a as object) as boolean
    a = f.mul(a, f.plain)
    if a[0] <> 0 and a[0] <> f.n[0] then return false
    return BigIsZero(a) or BigCmp(a, f.n) = 0
end function

' a to the power given as 64 hexadecimal digits, four bits at a time. a is in Montgomery form.
function MontPow(f as object, a as object, power as string) as object
    table = [f.one, a]
    for i = 2 to 15
        table.Push(f.mul(table[i - 1], a))
    end for
    out = f.one
    for i = 1 to 64
        out = f.sqr(f.sqr(f.sqr(f.sqr(out))))
        digit = Val(Mid(power, i, 1), 16)
        if digit > 0 then out = f.mul(out, table[digit])
    end for
    return out
end function

' --- The curve ----------------------------------------------------------------------------
'
' A point is [x, y, z] in Jacobian coordinates (x/z^2, y/z^3), and the point at infinity is
' invalid. How large a number gets, in multiples of the prime: a product or a square is
' below 1.01, so is a point made by P256Point, and a point made by P256Double or P256Add
' has x and y below 17.01 and z below 5.01. FpSub2, FpSub16, and FpSub32 each take away a
' number below 2, 16, or 32, so each use below says in its name what it relies on.

' The curve's fields and base point.
function P256New() as object
    c = {}
    c.f = FieldP()
    c.g = FieldOrder()
    c.b = MontIn(c.f, BigFromHex("5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"))
    c.base = P256Point(c, "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296" + "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5")
    c.baseTable = P256Table(c, c.base)
    return c
end function

' A point from its two coordinates as 128 hexadecimal digits, or invalid for one that is not
' on the curve: taking such a point from a stranger would give the key away.
function P256Point(c as object, hex as string) as object
    if Len(hex) <> 128 then return invalid
    f = c.f
    x = BigFromHex(Left(hex, 64))
    y = BigFromHex(Right(hex, 64))
    if BigCmp(x, f.n) >= 0 or BigCmp(y, f.n) >= 0 then return invalid
    x = FpMul(x, f.r2)
    y = FpMul(y, f.r2)
    ' y^2 + 3x = x^3 + b
    lhs = FpAdd(FpSqr(y), FpAdd(FpAdd(x, x), x))
    rhs = FpAdd(FpMul(FpSqr(x), x), c.b)
    if not MontIsZero(f, FpSub16(lhs, rhs)) then return invalid
    return [x, y, f.one]
end function

' A point's two coordinates as 128 hexadecimal digits. The point at infinity is invalid.
function P256Hex(c as object, point as object) as dynamic
    if point = invalid then return invalid
    f = c.f
    ' 1/z, as z to the power p - 2.
    inverse = MontPow(f, point[2], "ffffffff00000001000000000000000000000000fffffffffffffffffffffffd")
    square = FpSqr(inverse)
    x = MontOut(f, FpMul(point[0], square))
    y = MontOut(f, FpMul(point[1], FpMul(square, inverse)))
    return BigToHex(x) + BigToHex(y)
end function

' Twice a point.
function P256Double(c as object, point as object) as object
    if point = invalid then return invalid
    x = point[0]
    y = point[1]
    z = point[2]
    delta = FpSqr(z)
    gamma = FpSqr(y)
    beta = FpMul(x, gamma)
    alpha = FpMul(FpSub2(x, delta), FpAdd(x, delta))
    alpha = FpAdd(FpAdd(alpha, alpha), alpha)
    beta4 = FpAdd(beta, beta)
    beta4 = FpAdd(beta4, beta4)
    x3 = FpSub16(FpSqr(alpha), FpAdd(beta4, beta4))
    both = FpAdd(y, z)
    z3 = FpSub2(FpSub2(FpSqr(both), gamma), delta)
    gamma8 = FpSqr(gamma)
    gamma8 = FpAdd(gamma8, gamma8)
    gamma8 = FpAdd(gamma8, gamma8)
    gamma8 = FpAdd(gamma8, gamma8)
    y3 = FpSub16(FpMul(alpha, FpSub32(beta4, x3)), gamma8)
    return [x3, y3, z3]
end function

' The sum of two points.
function P256Add(c as object, p as object, q as object) as object
    if p = invalid then return q
    if q = invalid then return p
    z1z1 = FpSqr(p[2])
    z2z2 = FpSqr(q[2])
    u1 = FpMul(p[0], z2z2)
    u2 = FpMul(q[0], z1z1)
    s1 = FpMul(FpMul(p[1], q[2]), z2z2)
    s2 = FpMul(FpMul(q[1], p[2]), z1z1)
    h = FpSub2(u2, u1)
    r = FpSub2(s2, s1)
    if MontIsZero(c.f, h) then
        if MontIsZero(c.f, r) then return P256Double(c, p)
        return invalid
    end if
    i = FpAdd(h, h)
    i = FpSqr(i)
    j = FpMul(h, i)
    r = FpAdd(r, r)
    v = FpMul(u1, i)
    x3 = FpSub16(FpSqr(r), FpAdd(j, FpAdd(v, v)))
    s1j = FpMul(s1, j)
    y3 = FpSub16(FpMul(r, FpSub32(v, x3)), FpAdd(s1j, s1j))
    both = FpAdd(p[2], q[2])
    z3 = FpMul(FpSub2(FpSub2(FpSqr(both), z1z1), z2z2), h)
    return [x3, y3, z3]
end function

' The first fifteen multiples of a point, for P256Mul.
function P256Table(c as object, point as object) as object
    table = [invalid, point, P256Double(c, point)]
    for i = 3 to 15
        table.Push(P256Add(c, table[i - 1], point))
    end for
    return table
end function

' k times one point plus, where `other` is not "", that many times another: each number is 64
' hexadecimal digits and each point is given as its table. The two share their doublings.
function P256Mul(c as object, k as string, table as object, other = "" as string, otherTable = invalid as object) as object
    sum = invalid
    for i = 1 to 64
        if sum <> invalid then
            sum = P256Double(c, P256Double(c, P256Double(c, P256Double(c, sum))))
        end if
        digit = Val(Mid(k, i, 1), 16)
        if digit > 0 then sum = P256Add(c, sum, table[digit])
        if other <> "" then
            digit = Val(Mid(other, i, 1), 16)
            if digit > 0 then sum = P256Add(c, sum, otherTable[digit])
        end if
    end for
    return sum
end function

' --- What the curve is used for -----------------------------------------------------------

' Whether 64 hexadecimal digits make a private key: a number from 1 to the order less one.
function P256ValidKey(c as object, key as string) as boolean
    number = BigFromHex(key)
    return not BigIsZero(number) and BigCmp(number, c.g.n) < 0
end function

' The public key of a private one, as 128 hexadecimal digits.
function P256Public(c as object, key as string) as string
    return P256Hex(c, P256Mul(c, key, c.baseTable))
end function

' The secret two key pairs share: 64 hexadecimal digits, or invalid for a public key that is
' not a point on the curve.
function P256Shared(c as object, key as string, theirs as string) as dynamic
    point = P256Point(c, theirs)
    if point = invalid then return invalid
    shared = P256Hex(c, P256Mul(c, key, P256Table(c, point)))
    if shared = invalid then return invalid
    return Left(shared, 64)
end function

' a times b modulo the order, for plain numbers.
function P256OrderMul(c as object, a as object, b as object) as object
    return MontCanon(c.g, FnMul(FnMul(a, b), c.g.r2))
end function

' 1/a modulo the order, for a plain number: a to the power of the order less two.
function P256OrderInverse(c as object, a as object) as object
    g = c.g
    return MontOut(g, MontPow(g, MontIn(g, a), "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc63254f"))
end function

' A number below 2^256 modulo the order, which is above 2^255.
function P256OrderReduce(c as object, a as object) as object
    if BigCmp(a, c.g.n) >= 0 then return BigSub(a, c.g.n)
    return a
end function

' The first half of an ECDSA signature, which needs no message: a one-time number `k` and
' `r`, the point k times the base. Made ahead of time, it leaves little to do when a
' handshake has to be signed.
function P256Nonce(c as object, k as string) as object
    x = BigFromHex(Left(P256Public(c, k), 64))
    return {k: k, r: BigToHex(P256OrderReduce(c, x))}
end function

' An ECDSA signature of a SHA-256 digest with a private key and a nonce from P256Nonce: its
' `r` and `s` as 64 hexadecimal digits each, or invalid where this nonce makes none.
function P256Sign(c as object, key as string, digest as string, nonce as object) as dynamic
    r = BigFromHex(nonce.r)
    if BigIsZero(r) then return invalid
    e = P256OrderReduce(c, BigFromHex(digest))
    sum = BigAddMod(e, P256OrderMul(c, r, BigFromHex(key)), c.g.n)
    s = P256OrderMul(c, P256OrderInverse(c, BigFromHex(nonce.k)), sum)
    if BigIsZero(s) then return invalid
    return {r: nonce.r, s: BigToHex(s)}
end function

' Whether `r` and `s` sign a SHA-256 digest for a public key.
function P256Verify(c as object, theirs as string, digest as string, r as string, s as string) as boolean
    point = P256Point(c, theirs)
    if point = invalid or Len(r) <> 64 or Len(s) <> 64 then return false
    if not P256ValidKey(c, r) or not P256ValidKey(c, s) then return false
    w = P256OrderInverse(c, BigFromHex(s))
    u1 = BigToHex(P256OrderMul(c, P256OrderReduce(c, BigFromHex(digest)), w))
    u2 = BigToHex(P256OrderMul(c, BigFromHex(r), w))
    sum = P256Hex(c, P256Mul(c, u1, c.baseTable, u2, P256Table(c, point)))
    if sum = invalid then return false
    x = P256OrderReduce(c, BigFromHex(Left(sum, 64)))
    return BigToHex(x) = LCase(r)
end function
