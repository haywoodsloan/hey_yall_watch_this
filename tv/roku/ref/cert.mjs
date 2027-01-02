// A self-signed X.509 certificate for a P-256 key, built by hand, since a Roku has nothing
// that makes one. WebRTC checks a certificate only against the fingerprint in the description,
// so it needs no more than a name, dates, and the key.

import {createHash, createPrivateKey, createSign, generateKeyPairSync} from 'node:crypto';

const hex = (text) => Buffer.from(text, 'hex');
const der = (tag, ...parts) => {
	const body = Buffer.concat(parts);
	const size = body.length < 128 ? [body.length]
		: body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
	return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const ECDSA_SHA256 = der(0x30, hex('06082a8648ce3d040302'));
const EC_P256 = der(0x30, hex('06072a8648ce3d0201'), hex('06082a8648ce3d030107'));
const NAME = der(0x30, der(0x31, der(0x30, hex('0603550403'), der(0x0c, Buffer.from('hywt')))));
const VALIDITY = der(0x30, der(0x17, Buffer.from('250101000000Z')),
	der(0x17, Buffer.from('450101000000Z')));

// The certificate for the public key `point` (65 bytes, uncompressed), signed by `sign(bytes)`,
// which returns an ECDSA-SHA256 signature in DER. `serial` is 8 bytes.
export const selfSigned = (point, serial, sign) => {
	// Its first byte is from 64 to 127: above zero, and no longer than it needs to be.
	const number = Buffer.from(serial);
	number[0] = 0x40 | (number[0] & 0x3f);
	const tbs = der(0x30, der(0xa0, hex('020102')), der(0x02, number), ECDSA_SHA256, NAME, VALIDITY,
		NAME, der(0x30, EC_P256, der(0x03, Buffer.from([0]), point)));
	return der(0x30, tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), sign(tbs)));
};

// A certificate's fingerprint as a description writes it: SHA-256, in upper-case hex pairs.
export const fingerprint = (cert) => createHash('sha256').update(cert).digest('hex')
	.toUpperCase().match(/../g).join(':');

// A new key pair and its certificate: {key (for signing), point, cert}.
export const identity = () => {
	const {privateKey} = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
	const jwk = privateKey.export({format: 'jwk'});
	const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'),
		Buffer.from(jwk.y, 'base64url')]);
	const key = createPrivateKey({key: jwk, format: 'jwk'});
	const sign = (bytes) => createSign('SHA256').update(bytes).sign(key);
	const serial = createHash('sha256').update(point).digest().subarray(0, 8);
	return {key, point, cert: selfSigned(point, serial, sign)};
};
