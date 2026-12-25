<?php
/**
 * Plugin Name:       RadioTEDU Now Playing
 * Description:       Alttaki oynatıcı çubuğunu tam ekran "şimdi çalıyor" görünümüne açar: kapak ve senkron şarkı sözleri yan yana, aradaki çizgi sürüklenebilir; arka plan her istasyonun kendi renklerinde akar. Temaya dokunmaz; devre dışı bırakınca tamamen kalkar.
 * Version:           1.7.0
 * Requires at least: 5.0
 * Requires PHP:      7.0
 * Author:            RadioTEDU
 * License:           GPL-2.0-or-later
 * Text Domain:       radiotedu-nowplaying
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/live-clock.php';

add_action(
	'wp_enqueue_scripts',
	function () {
		$file = plugin_dir_path( __FILE__ ) . 'radiotedu-nowplaying.js';
		if ( ! file_exists( $file ) ) {
			return;
		}
		// Load after the theme's player script when it is registered (handle of assets/js/app.js).
		$deps = wp_script_is( 'radiotedu-app', 'registered' ) ? array( 'radiotedu-app' ) : array();
		wp_enqueue_script(
			'radiotedu-nowplaying',
			plugins_url( 'radiotedu-nowplaying.js', __FILE__ ),
			$deps,
			(string) filemtime( $file ),
			true
		);
	},
	20
);

// Must be registered before the theme's own back-button handler, hence in the head (see __rtNpBack in the script).
add_action(
	'wp_head',
	function () {
		echo '<script data-no-optimize="1" data-no-defer="1" data-cfasync="false" data-wpfc-render="false">window.__rtNpEarly=true;addEventListener("popstate",function(e){window.__rtNpBack&&window.__rtNpBack(e)});</script>' . "\n";
	},
	1
);
