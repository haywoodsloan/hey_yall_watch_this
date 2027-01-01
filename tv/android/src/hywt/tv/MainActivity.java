package hywt.tv;

import android.app.Activity;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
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

	/** Whether this is a debug build, which the tests use (tests/tv). */
	private boolean testing;
	private WebView web;
	/** The address shown: the site, or in a build for testing the one it was started with. */
	private Uri site = Uri.parse(SITE);
	/** The room the page was in when the app was last left ("" for none), to go back to. */
	private String room = "";

	@Override
	protected void onCreate(Bundle saved) {
		super.onCreate(saved);
		testing = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
		String address = getIntent().getStringExtra("address");
		if (testing && address != null) site = Uri.parse(address);
		if (saved != null) room = saved.getString(ROOM, "");
	}

	// A person who leaves the app, or turns the TV off, leaves the room: nobody there should see
	// a TV that no one watches, and no sound should go on behind another app. Coming back goes
	// back in.

	@Override
	protected void onStart() {
		super.onStart();
		open();
	}

	@Override
	protected void onStop() {
		if (web != null) {
			room = roomIn(web.getUrl());
			// The page says goodbye to the room as it is taken away.
			web.loadUrl(BLANK);
		}
		super.onStop();
	}

	@Override
	protected void onSaveInstanceState(Bundle state) {
		super.onSaveInstanceState(state);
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

	private void open() {
		if (web == null) {
			try {
				web = page();
			} catch (RuntimeException noWebView) {
				// Android throws where the WebView is missing or switched off.
				trouble(R.string.no_webview);
				return;
			}
		}
		setContentView(web);
		web.requestFocus();
		web.loadUrl(room.isEmpty() ? site.toString() : site + "#" + room);
	}

	private void close() {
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
				Uri to = request.getUrl();
				return !(String.valueOf(site.getScheme()).equals(to.getScheme())
						&& String.valueOf(site.getAuthority()).equals(to.getAuthority()));
			}

			@Override
			public void onReceivedError(WebView view, WebResourceRequest request,
					WebResourceError error) {
				if (!request.isForMainFrame()) return;
				room = roomIn(request.getUrl().toString());
				trouble(R.string.unreachable);
			}

			@Override
			public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
				// The device ran out of memory, or the page's process crashed: start it again.
				room = roomIn(view.getUrl());
				close();
				if (!isFinishing() && hasWindowFocus()) open();
				return true;
			}
		});
		return made;
	}

	/** Says what is wrong, with a button to try again. */
	private void trouble(int what) {
		float unit = getResources().getDisplayMetrics().density;
		LinearLayout box = new LinearLayout(this);
		box.setOrientation(LinearLayout.VERTICAL);
		box.setGravity(Gravity.CENTER);
		box.setPadding((int) (96 * unit), 0, (int) (96 * unit), 0);
		TextView words = new TextView(this);
		words.setText(what);
		words.setTextSize(20);
		words.setTextColor(Color.WHITE);
		words.setGravity(Gravity.CENTER);
		words.setPadding(0, 0, 0, (int) (24 * unit));
		Button again = new Button(this);
		again.setText(R.string.again);
		again.setOnClickListener(new View.OnClickListener() {
			@Override
			public void onClick(View view) {
				open();
			}
		});
		box.addView(words);
		box.addView(again, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
				ViewGroup.LayoutParams.WRAP_CONTENT));
		setContentView(box);
		again.requestFocus();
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
