// How the chat's editable box reads back what it holds (ui/plain-box.js): each browser keeps a
// line break its own way, and the text read back is what the box shows. The nodes here stand
// in for the page's: text, `<br>`, and lines of their own (`<div>`).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {PlainBox, plainOf} from '../../../web/js/ui/plain-box.js';

const text = (data) => ({nodeType: 3, nodeName: '#text', data, childNodes: []});
const element = (nodeName, ...childNodes) => ({nodeType: 1, nodeName, childNodes});
const br = () => element('BR');
const div = (...children) => element('DIV', ...children);
const box = (...children) => div(...children);

test('text with line feeds reads as it is, less the line feed a browser adds at the end', () => {
	assert.equal(plainOf(box()), '');
	assert.equal(plainOf(box(text('hello'))), 'hello');
	assert.equal(plainOf(box(text('one\ntwo'))), 'one\ntwo');
	// A last line feed shows no line: one more is there to show an empty last line.
	assert.equal(plainOf(box(text('one\n'))), 'one');
	assert.equal(plainOf(box(text('one\n\n'))), 'one\n');
	assert.equal(plainOf(box(text('one\ntwo\n'))), 'one\ntwo');
});

test('a <br> is a line break, and the last one in a line holds that line open', () => {
	assert.equal(plainOf(box(br())), '');
	assert.equal(plainOf(box(text('one'), br(), text('two'))), 'one\ntwo');
	assert.equal(plainOf(box(text('one'), br())), 'one');
	assert.equal(plainOf(box(text('one'), br(), br())), 'one\n');
});

test('lines of their own join with a line break, an empty one held open by a <br>', () => {
	assert.equal(plainOf(box(text('one'), div(text('two')))), 'one\ntwo');
	assert.equal(plainOf(box(div(text('one')), div(text('two')))), 'one\ntwo');
	assert.equal(plainOf(box(text('one'), div(br()))), 'one\n');
	assert.equal(plainOf(box(text('one'), div(br()), div(text('three')))), 'one\n\nthree');
	assert.equal(plainOf(box(div(text('one'), br()), div(br()))), 'one\n');
	assert.equal(plainOf(box(div(text('a\nb')), text('c'))), 'a\nb\nc');
});

test('formatting a browser added is read for its text', () => {
	assert.equal(plainOf(box(text('a '), element('B', text('bold')), text(' word'))), 'a bold word');
	assert.equal(plainOf(box(element('SPAN', text('x'), br(), text('y')))), 'x\ny');
});

test('the text before the caret keeps its last line break, so its length is the caret\'s place', () => {
	// The caret at the start of an empty last line: the whole is "one\n", and so is the text
	// before it.
	const before = {nodeType: 11, nodeName: '#document-fragment',
		childNodes: [text('one'), div()]};
	assert.equal(plainOf(before, false), 'one\n');
	assert.equal(plainOf(box(text('one'), div(br()))), 'one\n');
	// After a line feed in the text, which the whole drops at its end.
	assert.equal(plainOf({nodeType: 11, childNodes: [text('```\n')]}, false), '```\n');
	assert.equal(plainOf(box(text('```\n\n'))), '```\n');
});

// A box with nothing selected, and a paste of `text` and `files`: what it was given as a picture.
const pasted = (text, files) => {
	globalThis.document = {getSelection: () => ({rangeCount: 0, isCollapsed: true}),
		execCommand: () => {}};
	const got = [];
	const element = {childNodes: [], addEventListener() {}, removeAttribute() {}, setAttribute() {}};
	const plain = new PlainBox(element, {most: 100, onPicture: (file) => got.push(file.name)});
	plain.paste({preventDefault() {}, clipboardData: {getData: () => text, files}});
	delete globalThis.document;
	return got;
};
const file = (name, type) => ({name, type});

test('a paste with no text gives its first picture; with text, only the text goes in', () => {
	const files = [file('a.txt', 'text/plain'), file('one.png', 'image/png'),
		file('two.png', 'image/png')];
	assert.deepEqual(pasted('', files), ['one.png']);
	assert.deepEqual(pasted('words', files), []);
	assert.deepEqual(pasted('', [file('a.txt', 'text/plain')]), []);
	assert.deepEqual(pasted('', [file('a.svg', 'image/svg+xml')]), ['a.svg']);
});
