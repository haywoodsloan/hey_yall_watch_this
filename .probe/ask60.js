// For share-probe.cjs's --sharer-init: the capture asked for at most 60, as before Dec 22.
(() => {
	const least = (want) => ({...want, frameRate: want.frameRate.max > 60 ? {ideal: 60, max: 60}
		: want.frameRate});
	const media = navigator.mediaDevices, real = media.getDisplayMedia.bind(media);
	media.getDisplayMedia = (options) => real({...options, video: least(options.video)});
	const apply = MediaStreamTrack.prototype.applyConstraints;
	MediaStreamTrack.prototype.applyConstraints = function (want) {
		return apply.call(this, this.kind === 'video' ? least(want) : want);
	};
})();
