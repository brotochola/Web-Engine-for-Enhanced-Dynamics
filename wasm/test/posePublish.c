/*
 * W15: weedjsPost.js's publishPose and snapshotPrevPose as a walk over one bit a slot (1: the slot holds a body), 64
 * slots a word: a word with no body is one test, a full one 16 plain vector copies a column. A trial for the Box2D fork's
 * wrapper (wasm_wrapper.c), whose memory holds every column; not a kernel the engine loads.
 *
 * Two ways to copy four slots of which some hold a body: `_each`, a load and a store a body; `_blend`, the four old values
 * read back and written with the new ones (x, y and the previous pose, which only physics writes). Rotations are always
 * one store a body: a logic worker clears a slot's published rotation when it gives the slot a new life, at any time.
 */
#include <stdint.h>
#include <wasm_simd128.h>

typedef struct
{
	const uint64_t* bodies; /* a bit a slot */
	int32_t words;
	const float* x;
	const float* y;
	const float* rotC;
	const float* rotS;
	float* outX;
	float* outY;
	float* outC;
	float* outS;
	const int32_t* stamps; /* a block of 64 slots' rotations were last written at this epoch */
	int32_t since;		   /* the epoch the buffer written now was last published at */
	const int32_t* generation;
	const int32_t* seen;
} Pose;

static inline void copy_block( float* out, const float* in )
{
	for ( int k = 0; k < 64; k += 8 )
	{
		v128_t a = wasm_v128_load( in + k );
		v128_t b = wasm_v128_load( in + k + 4 );
		wasm_v128_store( out + k, a );
		wasm_v128_store( out + k + 4, b );
	}
}

static inline void copy_each( float* out, const float* in, uint32_t four )
{
	do
	{
		int k = __builtin_ctz( four );
		out[k] = in[k];
		four &= four - 1;
	}
	while ( four != 0 );
}

static inline void copy_blend( float* out, const float* in, uint32_t four )
{
	const v128_t lane = wasm_i32x4_const( 1, 2, 4, 8 );
	v128_t mask = wasm_i32x4_eq( wasm_v128_and( wasm_i32x4_splat( (int)four ), lane ), lane );
	wasm_v128_store( out, wasm_v128_bitselect( wasm_v128_load( in ), wasm_v128_load( out ), mask ) );
}

#define WALK_FOURS( m, body )                                                                                          \
	while ( m != 0 )                                                                                                     \
	{                                                                                                                    \
		int at = __builtin_ctzll( m ) & ~3;                                                                                \
		uint32_t four = (uint32_t)( m >> at ) & 15u;                                                                       \
		m &= ~( (uint64_t)15 << at );                                                                                      \
		body                                                                                                               \
	}

#define PUBLISH( name, some )                                                                                          \
	static inline void name##_block( const Pose* p, int w, uint64_t m )                                                  \
	{                                                                                                                    \
		const float *x = p->x + w * 64, *y = p->y + w * 64, *c = p->rotC + w * 64, *s = p->rotS + w * 64;                  \
		float *ox = p->outX + w * 64, *oy = p->outY + w * 64, *oc = p->outC + w * 64, *os = p->outS + w * 64;              \
		const int turned = (int32_t)( (uint32_t)p->stamps[w] - (uint32_t)p->since ) > 0;                                  \
		if ( m == ~(uint64_t)0 )                                                                                           \
		{                                                                                                                  \
			copy_block( ox, x );                                                                                             \
			copy_block( oy, y );                                                                                             \
			if ( turned )                                                                                                    \
			{                                                                                                                \
				copy_block( oc, c );                                                                                           \
				copy_block( os, s );                                                                                           \
			}                                                                                                                \
			return;                                                                                                          \
		}                                                                                                                  \
		if ( turned )                                                                                                      \
		{                                                                                                                  \
			WALK_FOURS( m, {                                                                                                 \
				if ( four == 15 )                                                                                              \
				{                                                                                                              \
					wasm_v128_store( ox + at, wasm_v128_load( x + at ) );                                                        \
					wasm_v128_store( oy + at, wasm_v128_load( y + at ) );                                                        \
					wasm_v128_store( oc + at, wasm_v128_load( c + at ) );                                                        \
					wasm_v128_store( os + at, wasm_v128_load( s + at ) );                                                        \
				}                                                                                                              \
				else                                                                                                           \
				{                                                                                                              \
					some( ox + at, x + at, four );                                                                               \
					some( oy + at, y + at, four );                                                                               \
					copy_each( oc + at, c + at, four );                                                                          \
					copy_each( os + at, s + at, four );                                                                          \
				}                                                                                                              \
			} )                                                                                                              \
			return;                                                                                                          \
		}                                                                                                                  \
		WALK_FOURS( m, {                                                                                                   \
			if ( four == 15 )                                                                                                \
			{                                                                                                                \
				wasm_v128_store( ox + at, wasm_v128_load( x + at ) );                                                          \
				wasm_v128_store( oy + at, wasm_v128_load( y + at ) );                                                          \
			}                                                                                                                \
			else                                                                                                             \
			{                                                                                                                \
				some( ox + at, x + at, four );                                                                                 \
				some( oy + at, y + at, four );                                                                                 \
			}                                                                                                                \
		} )                                                                                                                \
	}                                                                                                                    \
	__attribute__( ( export_name( #name ) ) ) void name( const Pose* p )                                                 \
	{                                                                                                                    \
		for ( int w = 0; w < p->words; w++ )                                                                               \
		{                                                                                                                  \
			const uint64_t m = p->bodies[w];                                                                                 \
			if ( m != 0 ) name##_block( p, w, m );                                                                           \
		}                                                                                                                  \
	}

PUBLISH( publish_each, copy_each )
PUBLISH( publish_blend, copy_blend )

/* The slots of block w whose body is not the one physics last saw. */
static inline uint64_t stale_slots( const Pose* p, int w )
{
	const int32_t* generation = p->generation + w * 64;
	const int32_t* seen = p->seen + w * 64;
	v128_t any = wasm_i32x4_const( 0, 0, 0, 0 );
	for ( int k = 0; k < 64; k += 4 )
	{
		any = wasm_v128_or( any, wasm_v128_xor( wasm_v128_load( generation + k ), wasm_v128_load( seen + k ) ) );
	}
	if ( !wasm_v128_any_true( any ) )
	{
		return 0;
	}
	uint64_t stale = 0;
	for ( int k = 0; k < 64; k += 4 )
	{
		v128_t ne = wasm_i32x4_ne( wasm_v128_load( generation + k ), wasm_v128_load( seen + k ) );
		stale |= (uint64_t)wasm_i32x4_bitmask( ne ) << k;
	}
	return stale;
}

/* After a respawn: as publish_each, without the slots whose body is an old life's; returns how many. The columns hold
   whole blocks of 64 slots. */
__attribute__( ( export_name( "publish_checked" ) ) ) int publish_checked( const Pose* p )
{
	int skipped = 0;
	for ( int w = 0; w < p->words; w++ )
	{
		uint64_t m = p->bodies[w];
		if ( m == 0 ) continue;
		const uint64_t stale = m & stale_slots( p, w );
		skipped += __builtin_popcountll( stale );
		m &= ~stale;
		if ( m != 0 ) publish_each_block( p, w, m );
	}
	return skipped;
}

/* outX and outY as the previous pose's columns. */
#define SNAPSHOT( name, some )                                                                                         \
	__attribute__( ( export_name( #name ) ) ) void name( const Pose* p )                                                 \
	{                                                                                                                    \
		for ( int w = 0; w < p->words; w++ )                                                                               \
		{                                                                                                                  \
			uint64_t m = p->bodies[w];                                                                                       \
			if ( m == 0 ) continue;                                                                                          \
			const float *x = p->x + w * 64, *y = p->y + w * 64;                                                              \
			float *ox = p->outX + w * 64, *oy = p->outY + w * 64;                                                            \
			if ( m == ~(uint64_t)0 )                                                                                         \
			{                                                                                                                \
				copy_block( ox, x );                                                                                           \
				copy_block( oy, y );                                                                                           \
				continue;                                                                                                      \
			}                                                                                                                \
			WALK_FOURS( m, {                                                                                                 \
				if ( four == 15 )                                                                                              \
				{                                                                                                              \
					wasm_v128_store( ox + at, wasm_v128_load( x + at ) );                                                        \
					wasm_v128_store( oy + at, wasm_v128_load( y + at ) );                                                        \
				}                                                                                                              \
				else                                                                                                           \
				{                                                                                                              \
					some( ox + at, x + at, four );                                                                               \
					some( oy + at, y + at, four );                                                                               \
				}                                                                                                              \
			} )                                                                                                              \
		}                                                                                                                  \
	}

SNAPSHOT( snapshot_each, copy_each )
SNAPSHOT( snapshot_blend, copy_blend )

/* The shape for the product: two columns a walk, x and y (the pose's and the previous pose's alike), then the rotations in
   a pass of their own over the turned blocks. A counted loop over the block's 16 fours: clearing the fours from the mask as
   they are taken is a chain each step waits for. */
static inline void pair_blend( float* outA, float* outB, const float* a, const float* b, uint64_t m )
{
	if ( m == ~(uint64_t)0 )
	{
		copy_block( outA, a );
		copy_block( outB, b );
		return;
	}
	const v128_t lane = wasm_i32x4_const( 1, 2, 4, 8 );
	for ( int k = 0; k < 64; k += 4 )
	{
		const int four = (int)( m >> k ) & 15;
		if ( four == 0 ) continue;
		const v128_t mask = wasm_i32x4_eq( wasm_v128_and( wasm_i32x4_splat( four ), lane ), lane );
		wasm_v128_store( outA + k, wasm_v128_bitselect( wasm_v128_load( a + k ), wasm_v128_load( outA + k ), mask ) );
		wasm_v128_store( outB + k, wasm_v128_bitselect( wasm_v128_load( b + k ), wasm_v128_load( outB + k ), mask ) );
	}
}

static inline void pair_each( float* outA, float* outB, const float* a, const float* b, uint64_t m )
{
	if ( m == ~(uint64_t)0 )
	{
		copy_block( outA, a );
		copy_block( outB, b );
		return;
	}
	for ( int k = 0; k < 64; k += 4 )
	{
		uint32_t four = (uint32_t)( m >> k ) & 15u;
		if ( four == 15 )
		{
			wasm_v128_store( outA + k, wasm_v128_load( a + k ) );
			wasm_v128_store( outB + k, wasm_v128_load( b + k ) );
			continue;
		}
		for ( ; four != 0; four &= four - 1 )
		{
			const int i = k + __builtin_ctz( four );
			outA[i] = a[i];
			outB[i] = b[i];
		}
	}
}

__attribute__( ( export_name( "snapshot_pairs" ) ) ) void snapshot_pairs( const Pose* p )
{
	for ( int w = 0; w < p->words; w++ )
	{
		const uint64_t m = p->bodies[w];
		if ( m != 0 ) pair_blend( p->outX + w * 64, p->outY + w * 64, p->x + w * 64, p->y + w * 64, m );
	}
}

__attribute__( ( export_name( "publish_pairs" ) ) ) void publish_pairs( const Pose* p )
{
	snapshot_pairs( p );
	for ( int w = 0; w < p->words; w++ )
	{
		const uint64_t m = p->bodies[w];
		if ( m == 0 || (int32_t)( (uint32_t)p->stamps[w] - (uint32_t)p->since ) <= 0 ) continue;
		pair_each( p->outC + w * 64, p->outS + w * 64, p->rotC + w * 64, p->rotS + w * 64, m );
	}
}
