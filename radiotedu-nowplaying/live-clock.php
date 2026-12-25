<?php
/**
 * Improves the answer of radiotedu-core's stations/{id}/live, through the filter it offers (radiotedu_station_live_payload).
 * radiotedu-core itself is not changed.
 *
 * 1. Reading the song from the stream fails now and then, and the answer then has no song. The last one is kept for a moment.
 * 2. radiotedu-core takes the moment it first saw a song for its start. The change really happened somewhere between the
 *    last sight of the song before and the first sight of this one: the middle is the best guess, and the more often anyone
 *    asks, the closer it gets. If nobody was asking, the start is unknown, and track_start_known says so.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const RADIOTEDU_NP_KEEP    = 30; // seconds a song survives empty answers
const RADIOTEDU_NP_MAX_GAP = 16; // seconds between two sights beyond which the start counts as unknown

/**
 * @param array|null $state   What is remembered about the station, null at first.
 * @param array      $payload The answer radiotedu-core is about to give.
 * @param int        $now     Current time.
 * @return array { state to remember, answer to give }
 */
function radiotedu_np_live_clock( $state, array $payload, $now ) {
	$track   = trim( (string) ( isset( $payload['track'] ) ? $payload['track'] : '' ) );
	$artist  = trim( (string) ( isset( $payload['artist'] ) ? $payload['artist'] : '' ) );
	$checked = isset( $payload['checked_at'] ) ? (int) strtotime( (string) $payload['checked_at'] ) : 0;
	$checked = $checked > 0 ? min( $checked, $now ) : $now;
	$key     = md5( strtolower( $artist . "\n" . $track ) );

	if ( '' === $track ) {
		if ( ! $state || $now - $state['seen'] > RADIOTEDU_NP_KEEP ) {
			return array( $state, $payload );
		}
	} elseif ( $state && $state['key'] === $key ) {
		$state['seen'] = max( $state['seen'], $checked );
	} elseif ( $state && ( $checked < $state['seen'] || ( $state['before'] === $key && $checked - $state['since'] < RADIOTEDU_NP_KEEP ) ) ) {
		$track = ''; // a slow request that still saw the song before: answer with the current one
	} else {
		$first = min( $now, $checked + 1 );
		$gap   = $state ? max( 0, $first - $state['seen'] ) : PHP_INT_MAX;
		$known = $gap <= RADIOTEDU_NP_MAX_GAP;
		$state = array(
			'key'     => $key,
			'before'  => $state ? $state['key'] : '',
			'since'   => $checked,
			'seen'    => $checked,
			'started' => $known ? $first - (int) round( $gap / 2 ) : $first,
			'known'   => $known,
			'song'    => array(),
		);
	}

	foreach ( array( 'track', 'artist', 'artwork_url', 'purchase' ) as $field ) {
		$given = isset( $payload[ $field ] ) ? $payload[ $field ] : null;
		if ( '' === $track ) {
			$payload[ $field ] = isset( $state['song'][ $field ] ) ? $state['song'][ $field ] : $given;
		} elseif ( is_array( $given ) ? array_filter( $given ) : $given ) {
			$state['song'][ $field ] = $given;
		}
	}
	if ( '' === $track ) {
		$payload['online'] = true;
	}
	$payload['track_started_at']  = gmdate( 'Y-m-d\TH:i:s+00:00', $state['started'] );
	$payload['track_start_known'] = $state['known'];
	return array( $state, $payload );
}

add_filter(
	'radiotedu_station_live_payload',
	function ( $payload ) {
		// Without these two radiotedu-core does not look for a song at all, so an empty answer means nothing.
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended
		if ( ! is_array( $payload ) || empty( $payload['station_id'] ) || ( empty( $_GET['player'] ) && empty( $_GET['clock'] ) ) ) {
			return $payload;
		}
		$name  = 'rt_np_clock_' . md5( (string) $payload['station_id'] );
		$state = get_transient( $name );
		list( $state, $payload ) = radiotedu_np_live_clock( is_array( $state ) ? $state : null, $payload, time() );
		if ( $state ) {
			set_transient( $name, $state, 12 * HOUR_IN_SECONDS );
		}
		return $payload;
	}
);
