// For hidden-probe.cjs's --sharer-init: the site as it is, but its capture asks for up to 120
// pictures a second; the share's worker still paces them to the quality's own rate.
(() => {
	const ask = {ideal: 120, max: 120};
	const media = navigator.mediaDevices, real = media.getDisplayMedia.bind(media);
	media.getDisplayMedia = (options) => real({...options, video: {...options.video, frameRate: ask}});
	const apply = MediaStreamTrack.prototype.applyConstraints;
	MediaStreamTrack.prototype.applyConstraints = function (want) {
		return apply.call(this, this.kind === 'video' ? {...want, frameRate: ask} : want);
	};
})();
