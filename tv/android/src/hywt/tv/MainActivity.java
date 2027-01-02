package hywt.tv;

import android.app.Activity;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The live site, edge to edge. The page does everything (web/js/ui/tv-view.js); the app only
 * shows it, says what the device's chip plays (Bridge), and hands it the remote's Back.
 */
public final class MainActivity extends Activity {
	private static final String SITE = "https://watchthis.mywire.org/?tv";
	private static final String BLANK = "about:blank";
	private static final String ROOM = "room";
	/** A page whose process dies again within this long is not started again by itself (ms). */
	private static final long DIED_MS = 60000;

	/** Whether this is a debug build, which the tests use (tests/tv). */
	private boolean testing;
	private WebView web;
	/** The address shown: the site, or in a build for testing the one it was started with. */
	private Uri site = Uri.parse(SITE);
	/** The room the page was in when the app was last left ("" for none), to go back to. */
	private String room = "";
	/** Whether the app is on the screen: from onStart to onStop. */
	private boolean started;
	/** When the page's process last died (uptime, ms). */
	private long diedAt = -DIED_MS;
	/** Whether the page now loading was refused for its certificate. */
	private boolean unsafe;
	/** Whether a build for testing was started as on a TV with no working WebView (tests/tv). */
	private boolean broken;

	@Override
	protected void onCreate(Bundle saved) {
		super.onCreate(saved);
		testing = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
		String address = getIntent().getStringExtra("address");
		if (testing && address != null) site = Uri.parse(address);
		broken = testing && getIntent().getBooleanExtra("no_webview", false);
		if (saved != null) room = saved.getString(ROOM, "");
	}

	// A person who leaves the app, or turns the TV off, leaves the room: nobody there should see
	// a TV that no one watches, and no sound should go on behind another app. Coming back goes
	// back in.

	@Override
	protected void onStart() {
		super.onStart();
		started = true;
		open();
	}

	@Override
	protected void onStop() {
		started = false;
		if (web != null) {
			remember();
			// The page says goodbye to the room as it is taken away.
			web.loadUrl(BLANK);
		}
		super.onStop();
	}

	@Override
	protected void onSaveInstanceState(Bundle state) {
		super.onSaveInstanceState(state);
		// Before Android 9 this comes ahead of onStop.
		remember();
		state.putString(ROOM, room);
	}

	@Override
	protected void onDestroy() {
		close();
		super.onDestroy();
	}

	private static String roomIn(String address) {
		String code = address == null ? null : Uri.parse(address).getFragment();
		return code == null ? "" : code;
	}

	private boolean onSite(Uri address) {
		return String.valueOf(site.getScheme()).equals(address.getScheme())
				&& String.valueOf(site.getAuthority()).equals(address.getAuthority());
	}

	/**
	 * Keeps the room the page is in. Only the site's own page says which: the blank one that
	 * stands in for it while the app is away says nothing.
	 */
	private void remember() {
		String address = web == null ? null : web.getUrl();
		if (address != null && onSite(Uri.parse(address))) room = roomIn(address);
	}

	/** The page keeps the TV awake while it shows a screen. One that is gone can't say it stopped. */
	private void sleepy() {
		getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
	}

	private void open() {
		if (web == null && !broken) {
			try {
				web = page();
			} catch (RuntimeException noWebView) {
				// Android throws where the WebView is missing or switched off.
			}
		}
		if (web == null) {
			trouble(R.string.no_webview);
			return;
		}
		sleepy();
		unsafe = false;
		setContentView(web);
		web.requestFocus();
		web.loadUrl(room.isEmpty() ? site.toString() : site + "#" + room);
	}

	private void close() {
		sleepy();
		if (web == null) return;
		if (web.getParent() != null) ((ViewGroup) web.getParent()).removeView(web);
		web.destroy();
		web = null;
	}

	private WebView page() {
		WebView made = new WebView(this);
		WebView.setWebContentsDebuggingEnabled(testing);
		made.setBackgroundColor(getColor(R.color.page));
		made.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
				ViewGroup.LayoutParams.MATCH_PARENT));
		WebSettings settings = made.getSettings();
		settings.setJavaScriptEnabled(true);
		settings.setDomStorageEnabled(true);
		// The person pressed the app's button to hear it.
		settings.setMediaPlaybackRequiresUserGesture(false);
		settings.setAllowFileAccess(false);
		settings.setAllowContentAccess(false);
		made.addJavascriptInterface(new Bridge(this), "HywtTV");
		made.setWebChromeClient(new WebChromeClient() {
			@Override
			public void onPermissionRequest(PermissionRequest request) {
				// A TV only watches and listens: no microphone, no camera.
				request.deny();
			}
		});
		made.setWebViewClient(new WebViewClient() {
			@Override
			public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
				// The bridge is for the site alone, so nothing else is ever shown here.
				return !onSite(request.getUrl());
			}

			@Override
			public void onReceivedError(WebView view, WebResourceRequest request,
					WebResourceError error) {
				if (!request.isForMainFrame() || !onSite(request.getUrl())) return;
				room = roomIn(request.getUrl().toString());
				trouble(unsafe ? R.string.unsafe : R.string.unreachable);
			}

			@Override
			public void onReceivedHttpError(WebView view, WebResourceRequest request,
					WebResourceResponse answer) {
				// The site's own "not found" or "try later" has no way on from it for a remote.
				if (!request.isForMainFrame() || !onSite(request.getUrl())) return;
				room = roomIn(request.getUrl().toString());
				trouble(R.string.unreachable);
			}

			@Override
			public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
				// Most often the TV's clock is wrong, as after a power cut.
				handler.cancel();
				unsafe = true;
				trouble(R.string.unsafe);
			}

			@Override
			public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
				// The device ran out of memory, or the page's process crashed: start it again, in
				// its room. One that dies again at once would go on doing so, in and out of the
				// room, so the person is asked.
				remember();
				close();
				long now = SystemClock.uptimeMillis();
				boolean again = now - diedAt < DIED_MS;
				diedAt = now;
				// While the app is away, coming back opens it.
				if (isFinishing() || !started) return true;
				if (again) trouble(R.string.stopped);
				else open();
				return true;
			}
		});
		return made;
	}

	/**
	 * Says what is wrong, with a button to try again, in the page's own look (web/css/app.css). A
	 * TV with no working WebView also gets the way to it in Google Play, where it has one (Store).
	 */
	private void trouble(int what) {
		sleepy();
		float unit = getResources().getDisplayMetrics().density;
		boolean play = what == R.string.no_webview && Store.webView(this) != null;
		LinearLayout box = new LinearLayout(this);
		box.setOrientation(LinearLayout.VERTICAL);
		box.setGravity(Gravity.CENTER);
		box.setPadding((int) (96 * unit), 0, (int) (96 * unit), 0);
		TextView words = new TextView(this);
		words.setText(play ? R.string.no_webview_play : what);
		words.setTextSize(20);
		words.setTextColor(getColor(R.color.text));
		words.setGravity(Gravity.CENTER);
		words.setPadding(0, 0, 0, (int) (22 * unit));
		LinearLayout row = new LinearLayout(this);
		row.setGravity(Gravity.CENTER);
		Button again = button(R.string.again, !play, unit);
		again.setOnClickListener(new View.OnClickListener() {
			@Override
			public void onClick(View view) {
				open();
			}
		});
		Button first = again;
		if (play) {
			first = button(R.string.play, true, unit);
			first.setOnClickListener(new View.OnClickListener() {
				@Override
				public void onClick(View view) {
					Store.open(MainActivity.this);
				}
			});
			row.addView(first, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
					ViewGroup.LayoutParams.WRAP_CONTENT));
		}
		row.addView(again, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
				ViewGroup.LayoutParams.WRAP_CONTENT));
		box.addView(words);
		box.addView(row, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
				ViewGroup.LayoutParams.WRAP_CONTENT));
		setContentView(box);
		first.requestFocus();
	}

	/**
	 * One of the page's buttons: its main one amber, another dark, and the one the remote is on
	 * inside a ring of amber a little way out.
	 */
	private Button button(int says, boolean main, float unit) {
		Button made = new Button(this);
		made.setText(says);
		made.setAllCaps(false);
		made.setTextSize(18);
		made.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
		made.setTextColor(getColor(main ? R.color.accent_ink : R.color.text));
		StateListDrawable look = new StateListDrawable();
		look.addState(new int[] {android.R.attr.state_focused}, face(main, true, unit));
		look.addState(new int[0], face(main, false, unit));
		made.setBackground(look);
		// Android's own button lifts and casts a shadow, which the page's never do.
		made.setStateListAnimator(null);
		made.setMinHeight(0);
		made.setMinimumHeight(0);
		made.setPadding((int) (34 * unit), (int) (17 * unit), (int) (34 * unit), (int) (17 * unit));
		return made;
	}

	private Drawable face(boolean main, boolean on, float unit) {
		int gap = (int) (6 * unit);
		GradientDrawable ring = new GradientDrawable();
		ring.setColor(Color.TRANSPARENT);
		if (on) ring.setStroke((int) (3 * unit), getColor(R.color.accent));
		ring.setCornerRadius(16 * unit);
		GradientDrawable face = new GradientDrawable();
		face.setColor(getColor(main ? R.color.accent : R.color.raised));
		if (!main) face.setStroke(Math.max(1, (int) unit), getColor(R.color.border));
		face.setCornerRadius(10 * unit);
		LayerDrawable both = new LayerDrawable(new Drawable[] {ring, face});
		both.setLayerInset(1, gap, gap, gap, gap);
		return both;
	}

	/**
	 * Back is the page's first: it closes its menu, or leaves the room. Otherwise the app closes.
	 * Android 13's replacement for this method is missing on the older half of the TVs out there.
	 */
	@Override
	@SuppressWarnings("deprecation")
	public void onBackPressed() {
		if (web == null || web.getParent() == null) {
			finish();
			return;
		}
		web.evaluateJavascript("!!window.__hywtBack && window.__hywtBack()",
				new ValueCallback<String>() {
					@Override
					public void onReceiveValue(String took) {
						if (!"true".equals(took)) finish();
					}
				});
	}
}
