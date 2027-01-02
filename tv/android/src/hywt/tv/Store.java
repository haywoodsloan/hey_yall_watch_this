package hywt.tv;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.webkit.WebView;

/**
 * Google Play's page for the WebView this TV shows the site with, where a person updates it,
 * installs it, or switches it back on. It is the one thing the app opens outside itself, and
 * what is on it is free.
 */
final class Store {
	private static final String PLAY = "com.android.vending";
	/** Google's WebView, which Play lists. Another maker's comes with its system's own updates. */
	private static final String WEBVIEW = "com.google.android.webview";
	/** Play's own address for an app's page, then the one Google's documentation gives. */
	private static final String[] PAGES = {"market://details?id=",
			"https://play.google.com/store/apps/details?id="};

	private Store() {
	}

	/** The way to that page, or null on a TV without Google Play or with another maker's WebView. */
	static Intent webView(Context context) {
		String name = WEBVIEW;
		try {
			PackageInfo now = WebView.getCurrentWebViewPackage();
			if (now != null) name = now.packageName;
		} catch (RuntimeException none) {
			// No WebView to ask: Google's is the one to get.
		}
		// Its test versions have pages of their own, under names that start with its name.
		if (!name.equals(WEBVIEW) && !name.startsWith(WEBVIEW + ".")) return null;
		for (String page : PAGES) {
			// Only ever Play itself: a TV has no browser to show an address in.
			Intent open = new Intent(Intent.ACTION_VIEW, Uri.parse(page + name)).setPackage(PLAY);
			if (open.resolveActivity(context.getPackageManager()) != null) return open;
		}
		return null;
	}

	/** Shows that page. */
	static void open(Context context) {
		Intent page = webView(context);
		if (page == null) return;
		try {
			context.startActivity(page);
		} catch (RuntimeException refused) {
			// Play was taken away or switched off since it was asked: the words still say what to do.
		}
	}
}
