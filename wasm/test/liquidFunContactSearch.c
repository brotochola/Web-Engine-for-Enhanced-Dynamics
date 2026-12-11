/*
 * E-608: LiquidFun's particle contact search, today's against a search over particles sorted by cell. A trial for the
 * Box2D fork (box2d+liquidfun/src/lf_particle_system.c), not a kernel the engine loads.
 *
 * build_list + find_list: BuildGrid and FindContactsRange as the fork has them: a hash of linked lists, 9 buckets a
 * particle. sort_cells + find_runs / find_lanes: a counting sort into the cells of the particles' bounding box, row by
 * row, with x, y and id copied side by side; the three cells of a grid row are one run, so a particle reads 3 runs.
 * Each cell keeps its ids descending, as a list's head insertion leaves them, so the contacts come out the same and in
 * the same order.
 */
#include <stdint.h>
#include <wasm_simd128.h>

#define EMPTY 0xFFFF

typedef struct
{
	uint16_t a, b;
	float nx, ny;
	float weight;
} Contact;

typedef struct
{
	const float* posX;
	const float* posY;
	float diameter;
	float invDiameter;
	int32_t count;
	/* today's grid */
	int32_t hashSize;
	uint16_t* cellHead;
	uint16_t* next;
	int32_t* cellX;
	int32_t* cellY;
	/* the sorted cells: start has (w + 2) * (h + 2) + 1 entries, a border of empty cells round the box */
	int32_t maxCells;
	uint32_t* start;
	uint32_t* cellOf;
	float* sortedX;
	float* sortedY;
	uint16_t* sortedId;
	int32_t width; /* with the border, written by sort_cells */
	/* what a range finds */
	Contact* out;
	int32_t outCapacity;
} Search;

static inline int floor_cell( float v )
{
	return (int)__builtin_floorf( v );
}

static inline uint32_t hash_cell( int ix, int iy, int hashSize )
{
	uint32_t h = ( (uint32_t)ix * 92837111u ) ^ ( (uint32_t)iy * 689287499u );
	return h & (uint32_t)( hashSize - 1 );
}

static inline uint16_t neighbor_buckets( int ix, int iy, int hashSize, uint32_t buckets[9] )
{
	int index = 0;
	for ( int dy = -1; dy <= 1; dy++ )
	{
		for ( int dx = -1; dx <= 1; dx++ )
		{
			buckets[index++] = hash_cell( ix + dx, iy + dy, hashSize );
		}
	}
	uint16_t aliasMask = 0;
	if ( buckets[0] == buckets[4] ) aliasMask |= ( 1u << 0 ) | ( 1u << 4 );
	if ( buckets[0] == buckets[8] ) aliasMask |= ( 1u << 0 ) | ( 1u << 8 );
	if ( buckets[1] == buckets[3] ) aliasMask |= ( 1u << 1 ) | ( 1u << 3 );
	if ( buckets[1] == buckets[5] ) aliasMask |= ( 1u << 1 ) | ( 1u << 5 );
	if ( buckets[2] == buckets[4] ) aliasMask |= ( 1u << 2 ) | ( 1u << 4 );
	if ( buckets[2] == buckets[6] ) aliasMask |= ( 1u << 2 ) | ( 1u << 6 );
	if ( buckets[3] == buckets[7] ) aliasMask |= ( 1u << 3 ) | ( 1u << 7 );
	if ( buckets[4] == buckets[6] ) aliasMask |= ( 1u << 4 ) | ( 1u << 6 );
	if ( buckets[4] == buckets[8] ) aliasMask |= ( 1u << 4 ) | ( 1u << 8 );
	if ( buckets[5] == buckets[7] ) aliasMask |= ( 1u << 5 ) | ( 1u << 7 );
	return aliasMask;
}

static inline float inv_sqrt( float x )
{
	float inv = 1.0f / __builtin_sqrtf( x );
	return inv * ( 1.5f - 0.5f * x * inv * inv );
}

__attribute__( ( export_name( "build_list" ) ) ) void build_list( Search* s )
{
	__builtin_memset( s->cellHead, 0xFF, (unsigned long)s->hashSize * sizeof( uint16_t ) );
	for ( int i = 0; i < s->count; i++ )
	{
		int ix = floor_cell( s->posX[i] * s->invDiameter );
		int iy = floor_cell( s->posY[i] * s->invDiameter );
		s->cellX[i] = ix;
		s->cellY[i] = iy;
		uint32_t cell = hash_cell( ix, iy, s->hashSize );
		s->next[i] = s->cellHead[cell];
		s->cellHead[cell] = (uint16_t)i;
	}
}

__attribute__( ( export_name( "find_list" ) ) ) int find_list( const Search* s, int first, int last )
{
	const float squaredDiameter = s->diameter * s->diameter;
	const float invDiameter = s->invDiameter;
	const float* posX = s->posX;
	const float* posY = s->posY;
	int found = 0;
	for ( int i = first; i < last; i++ )
	{
		int ix = s->cellX[i];
		int iy = s->cellY[i];
		uint32_t buckets[9];
		uint16_t aliasMask = neighbor_buckets( ix, iy, s->hashSize, buckets );
		int index = 0;
		for ( int dy = -1; dy <= 1; dy++ )
		{
			for ( int dx = -1; dx <= 1; dx++, index++ )
			{
				uint16_t head = s->cellHead[buckets[index]];
				if ( head == EMPTY )
				{
					continue;
				}
				int filterCell = ( aliasMask & (uint16_t)( 1u << index ) ) != 0;
				for ( uint16_t j = head; j != EMPTY; j = s->next[j] )
				{
					if ( filterCell && ( s->cellX[j] != ix + dx || s->cellY[j] != iy + dy ) )
					{
						continue;
					}
					if ( (int)j <= i )
					{
						continue;
					}
					float ddx = posX[j] - posX[i];
					float ddy = posY[j] - posY[i];
					float distSqr = ddx * ddx + ddy * ddy;
					if ( distSqr < squaredDiameter && distSqr > 1e-9f && found < s->outCapacity )
					{
						float invD = inv_sqrt( distSqr );
						Contact* c = s->out + found++;
						c->a = (uint16_t)i;
						c->b = j;
						c->nx = ddx * invD;
						c->ny = ddy * invD;
						c->weight = 1.0f - distSqr * invD * invDiameter;
					}
				}
			}
		}
	}
	return found;
}

/* 1, or 0 when the box has more cells than `maxCells` (a search for sparse worlds is not in this trial). */
__attribute__( ( export_name( "sort_cells" ) ) ) int sort_cells( Search* s )
{
	const int n = s->count;
	const v128_t inv = wasm_f32x4_splat( s->invDiameter );
	int minX = INT32_MAX, minY = INT32_MAX, maxX = INT32_MIN, maxY = INT32_MIN;
	int i = 0;
	if ( n >= 4 )
	{
		v128_t loX = wasm_i32x4_splat( INT32_MAX ), loY = loX;
		v128_t hiX = wasm_i32x4_splat( INT32_MIN ), hiY = hiX;
		for ( ; i + 4 <= n; i += 4 )
		{
			v128_t cx = wasm_i32x4_trunc_sat_f32x4( wasm_f32x4_floor( wasm_f32x4_mul( wasm_v128_load( s->posX + i ), inv ) ) );
			v128_t cy = wasm_i32x4_trunc_sat_f32x4( wasm_f32x4_floor( wasm_f32x4_mul( wasm_v128_load( s->posY + i ), inv ) ) );
			wasm_v128_store( s->cellX + i, cx );
			wasm_v128_store( s->cellY + i, cy );
			loX = wasm_i32x4_min( loX, cx );
			loY = wasm_i32x4_min( loY, cy );
			hiX = wasm_i32x4_max( hiX, cx );
			hiY = wasm_i32x4_max( hiY, cy );
		}
		int32_t t[16];
		wasm_v128_store( t, loX );
		wasm_v128_store( t + 4, loY );
		wasm_v128_store( t + 8, hiX );
		wasm_v128_store( t + 12, hiY );
		for ( int k = 0; k < 4; k++ )
		{
			if ( t[k] < minX ) minX = t[k];
			if ( t[4 + k] < minY ) minY = t[4 + k];
			if ( t[8 + k] > maxX ) maxX = t[8 + k];
			if ( t[12 + k] > maxY ) maxY = t[12 + k];
		}
	}
	for ( ; i < n; i++ )
	{
		int ix = floor_cell( s->posX[i] * s->invDiameter );
		int iy = floor_cell( s->posY[i] * s->invDiameter );
		s->cellX[i] = ix;
		s->cellY[i] = iy;
		if ( ix < minX ) minX = ix;
		if ( iy < minY ) minY = iy;
		if ( ix > maxX ) maxX = ix;
		if ( iy > maxY ) maxY = iy;
	}
	const int64_t w = (int64_t)maxX - minX + 3;
	const int64_t h = (int64_t)maxY - minY + 3;
	if ( w * h > s->maxCells )
	{
		return 0;
	}
	const int width = (int)w;
	const int cells = (int)( w * h );
	s->width = width;
	uint32_t* start = s->start;
	uint32_t* cellOf = s->cellOf;
	__builtin_memset( start, 0, (unsigned long)( cells + 1 ) * sizeof( uint32_t ) );
	const int origin = width + 1 - minX - minY * width;
	for ( i = 0; i < n; i++ )
	{
		uint32_t c = (uint32_t)( origin + s->cellX[i] + s->cellY[i] * width );
		cellOf[i] = c;
		start[c]++;
	}
	uint32_t sum = 0;
	for ( int c = 0; c <= cells; c++ )
	{
		sum += start[c];
		start[c] = sum;
	}
	/* Each cell's end comes down to its start as its ids go in from the last place back: descending. */
	float* sortedX = s->sortedX;
	float* sortedY = s->sortedY;
	uint16_t* sortedId = s->sortedId;
	for ( i = 0; i < n; i++ )
	{
		uint32_t at = --start[cellOf[i]];
		sortedX[at] = s->posX[i];
		sortedY[at] = s->posY[i];
		sortedId[at] = (uint16_t)i;
	}
	return 1;
}

__attribute__( ( export_name( "find_runs" ) ) ) int find_runs( const Search* s, int first, int last )
{
	const float squaredDiameter = s->diameter * s->diameter;
	const float invDiameter = s->invDiameter;
	const float* sortedX = s->sortedX;
	const float* sortedY = s->sortedY;
	const uint16_t* sortedId = s->sortedId;
	const int width = s->width;
	int found = 0;
	for ( int i = first; i < last; i++ )
	{
		const float x = s->posX[i];
		const float y = s->posY[i];
		const uint32_t* row = s->start + s->cellOf[i] - width - 1;
		for ( int r = 0; r < 3; r++, row += width )
		{
			const uint32_t end = row[3];
			for ( uint32_t k = row[0]; k < end; k++ )
			{
				const int j = sortedId[k];
				if ( j <= i )
				{
					continue;
				}
				float ddx = sortedX[k] - x;
				float ddy = sortedY[k] - y;
				float distSqr = ddx * ddx + ddy * ddy;
				if ( distSqr < squaredDiameter && distSqr > 1e-9f && found < s->outCapacity )
				{
					float invD = inv_sqrt( distSqr );
					Contact* c = s->out + found++;
					c->a = (uint16_t)i;
					c->b = (uint16_t)j;
					c->nx = ddx * invD;
					c->ny = ddy * invD;
					c->weight = 1.0f - distSqr * invD * invDiameter;
				}
			}
		}
	}
	return found;
}

/* The four candidates from place k on: their distances and which of them are contacts (ids past i, inside the run). */
#define TEST_FOUR( k, left )                                                                                           \
	v128_t ddx = wasm_f32x4_sub( wasm_v128_load( sortedX + ( k ) ), x4 );                                                \
	v128_t ddy = wasm_f32x4_sub( wasm_v128_load( sortedY + ( k ) ), y4 );                                                \
	v128_t distSqr = wasm_f32x4_add( wasm_f32x4_mul( ddx, ddx ), wasm_f32x4_mul( ddy, ddy ) );                           \
	v128_t ids = wasm_u32x4_load16x4( sortedId + ( k ) );                                                                \
	v128_t hit = wasm_v128_and( wasm_v128_and( wasm_f32x4_lt( distSqr, reach4 ), wasm_f32x4_gt( distSqr, least4 ) ),     \
								wasm_i32x4_gt( ids, i4 ) );                                                                \
	uint32_t bits = wasm_i32x4_bitmask( hit ) & ( ( left ) >= 4 ? 15u : ( 1u << ( left ) ) - 1u );

/* A contact's four words in lanes, then each survivor's row: written at `to`, which moves on only past a survivor. */
#define PUSH_FOUR()                                                                                                    \
	v128_t inv = wasm_f32x4_div( one4, wasm_f32x4_sqrt( distSqr ) );                                                     \
	inv = wasm_f32x4_mul(                                                                                                \
		inv, wasm_f32x4_sub( threeHalves4,                                                                                 \
							 wasm_f32x4_mul( wasm_f32x4_mul( wasm_f32x4_mul( half4, distSqr ), inv ), inv ) ) );                \
	v128_t ab = wasm_v128_or( a4, wasm_i32x4_shl( ids, 16 ) );                                                           \
	v128_t nx = wasm_f32x4_mul( ddx, inv );                                                                              \
	v128_t ny = wasm_f32x4_mul( ddy, inv );                                                                              \
	v128_t weight = wasm_f32x4_sub( one4, wasm_f32x4_mul( wasm_f32x4_mul( distSqr, inv ), invDiameter4 ) );              \
	v128_t lo0 = wasm_i32x4_shuffle( ab, nx, 0, 4, 1, 5 );                                                               \
	v128_t hi0 = wasm_i32x4_shuffle( ab, nx, 2, 6, 3, 7 );                                                               \
	v128_t lo1 = wasm_i32x4_shuffle( ny, weight, 0, 4, 1, 5 );                                                           \
	v128_t hi1 = wasm_i32x4_shuffle( ny, weight, 2, 6, 3, 7 );                                                           \
	wasm_v128_store( to, wasm_i64x2_shuffle( lo0, lo1, 0, 2 ) );                                                         \
	to += bits & 1;                                                                                                      \
	wasm_v128_store( to, wasm_i64x2_shuffle( lo0, lo1, 1, 3 ) );                                                         \
	to += ( bits >> 1 ) & 1;                                                                                             \
	wasm_v128_store( to, wasm_i64x2_shuffle( hi0, hi1, 0, 2 ) );                                                         \
	to += ( bits >> 2 ) & 1;                                                                                             \
	wasm_v128_store( to, wasm_i64x2_shuffle( hi0, hi1, 1, 3 ) );                                                         \
	to += bits >> 3;

__attribute__( ( export_name( "find_lanes" ) ) ) int find_lanes( const Search* s, int first, int last )
{
	const v128_t reach4 = wasm_f32x4_splat( s->diameter * s->diameter );
	const v128_t least4 = wasm_f32x4_splat( 1e-9f );
	const v128_t one4 = wasm_f32x4_splat( 1.0f );
	const v128_t half4 = wasm_f32x4_splat( 0.5f );
	const v128_t threeHalves4 = wasm_f32x4_splat( 1.5f );
	const v128_t invDiameter4 = wasm_f32x4_splat( s->invDiameter );
	const float* sortedX = s->sortedX;
	const float* sortedY = s->sortedY;
	const uint16_t* sortedId = s->sortedId;
	const int width = s->width;
	Contact* to = s->out;
	/* Four rows past the last contact may be written. */
	const Contact* full = s->out + s->outCapacity - 4;
	for ( int i = first; i < last; i++ )
	{
		const v128_t x4 = wasm_v128_load32_splat( s->posX + i );
		const v128_t y4 = wasm_v128_load32_splat( s->posY + i );
		const v128_t i4 = wasm_i32x4_splat( i );
		const v128_t a4 = i4;
		const uint32_t* row = s->start + s->cellOf[i] - width - 1;
		for ( int r = 0; r < 3; r++, row += width )
		{
			int left = (int)( row[3] - row[0] );
			for ( uint32_t k = row[0]; left > 0; k += 4, left -= 4 )
			{
				TEST_FOUR( k, left )
				if ( bits == 0 || to > full )
				{
					continue;
				}
				PUSH_FOUR()
			}
		}
	}
	return (int)( to - s->out );
}
