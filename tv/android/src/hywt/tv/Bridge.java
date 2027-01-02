package hywt.tv;

import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.os.Build;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import java.util.List;
import java.util.Locale;

/**
 * What the page can ask of the app, as `HywtTV` (web/js/tv.js's `app`). The page calls these on a
 * thread of the WebView's own.
 */
final class Bridge {
	private final MainActivity activity;

	Bridge(MainActivity activity) {
		this.activity = activity;
	}

	/**
	 * Whether the device's chip, never its processor, plays `type` ("video/avc") at this size and
	 * rate (web/js/engine/reach.js).
	 */
	@JavascriptInterface
	public boolean plays(String type, int width, int height, int rate) {
		for (MediaCodecInfo codec : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
			if (codec.isEncoder() || !isChip(codec)) continue;
			for (String each : codec.getSupportedTypes()) {
				if (each.equalsIgnoreCase(type) && plays(codec.getCapabilitiesForType(each)
						.getVideoCapabilities(), width, height, rate)) return true;
			}
		}
		return false;
	}

	private static boolean plays(MediaCodecInfo.VideoCapabilities able, int width, int height,
			int rate) {
		if (able == null) return false;
		if (Build.VERSION.SDK_INT >= 29) {
			// What the maker promises at full speed, where it says so at all.
			List<MediaCodecInfo.VideoCapabilities.PerformancePoint> promised =
					able.getSupportedPerformancePoints();
			if (promised != null && !promised.isEmpty()) {
				MediaCodecInfo.VideoCapabilities.PerformancePoint asked =
						new MediaCodecInfo.VideoCapabilities.PerformancePoint(width, height, rate);
				for (MediaCodecInfo.VideoCapabilities.PerformancePoint point : promised) {
					if (point.covers(asked)) return true;
				}
				return false;
			}
		}
		return able.areSizeAndRateSupported(width, height, rate);
	}

	private static boolean isChip(MediaCodecInfo codec) {
		if (Build.VERSION.SDK_INT >= 29) return codec.isHardwareAccelerated();
		String name = codec.getName().toLowerCase(Locale.ROOT);
		return !name.startsWith("omx.google.") && !name.startsWith("c2.android.");
	}

	/**
	 * Whether the app can show Google Play's page for the TV's WebView (Store). The page offers it
	 * on a TV whose WebView is too old to play streams.
	 */
	@JavascriptInterface
	public boolean updates() {
		return Store.webView(activity) != null;
	}

	/** Shows that page. Coming back from it opens the site again. */
	@JavascriptInterface
	public void update() {
		activity.runOnUiThread(new Runnable() {
			@Override
			public void run() {
				Store.open(activity);
			}
		});
	}

	/** Keeps the TV from going to sleep or to its screen saver while the person is in a room. */
	@JavascriptInterface
	public void awake(final boolean on) {
		activity.runOnUiThread(new Runnable() {
			@Override
			public void run() {
				int flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;
				if (on) activity.getWindow().addFlags(flag);
				else activity.getWindow().clearFlags(flag);
			}
		});
	}
}
