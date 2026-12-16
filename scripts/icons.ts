import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import satori from 'satori';
import sharp from 'sharp';
import { PLATE_COLORS, PLATE_RATIOS as R } from '../lib/plate-style';

/*
 * Home-screen icons, generated rather than hand-drawn.
 *
 * The artwork is the plate itself: the green tile, the inset keyline, white
 * letters, though the letters are rounded where the plate's are not. Generating it from the same constants the app uses means the icon
 * cannot drift away from the thing it depicts, and re-running this after a
 * colour change is one command rather than a round trip through a drawing tool.
 *
 * satori lays out the tile and converts the text to paths using a committed
 * TrueType face; sharp rasterises the result. Nothing here needs a browser.
 */

const PUBLIC = join(process.cwd(), 'public');
/*
 * The tab icon is the one that cannot live in public/. Next puts an icon it
 * discovers in app/ ahead of anything metadata.icons declares, so a file here
 * is the only way to win the tab — which is precisely how the scaffolded
 * favicon.ico held it while the plate artwork sat behind it in the metadata.
 */
const APP = join(process.cwd(), 'app');

/*
 * maskRadius is the corner the platform will cut, as a fraction of the side.
 * Where it is set, the keyline is traced as an inward offset of that cut
 * instead of keeping the plate's own corner — see tile().
 */
const SIZES = [
  { file: 'icon-192.png', dir: PUBLIC, size: 192, safeArea: 1, maskRadius: 0 },
  { file: 'icon-512.png', dir: PUBLIC, size: 512, safeArea: 1, maskRadius: 0 },
  /*
   * iOS masks the home-screen icon to its own shape whatever the artwork says.
   * That shape is not a circular rounded rectangle but a continuous-curvature
   * one: the corner starts bending about 1.53 radii from the corner, so it is
   * softer and longer than a circle of the same radius. A keyline with a
   * circular corner, even one concentric in radius, turns visibly tighter than
   * the edge it sits inside. So on this size the keyline is traced as an inward
   * offset of the mask itself — see continuousKeyline().
   *
   * 0.2237 of the side is the corner radius Apple has used since iOS 7.
   */
  { file: 'apple-touch-icon.png', dir: PUBLIC, size: 180, safeArea: 1, maskRadius: 0.2237 },
  /*
   * Android crops maskable icons to its own shape, anywhere from a circle to a
   * squircle, and only the middle 80% is guaranteed to survive. The artwork is
   * scaled down to sit inside that, which is what keeps the keyline clear here.
   */
  { file: 'icon-maskable-512.png', dir: PUBLIC, size: 512, safeArea: 0.78, maskRadius: 0 },
  /*
   * The browser tab, rendered at the size it is actually shown rather than
   * scaled down from a large one — a downscaled keyline lands between pixels
   * and greys out. At this size the keyline hits the 2px floor in tile() and
   * so reads heavier than it does on the home screen, which is the trade for
   * it being visible at all.
   *
   * A png, not an .ico: sharp cannot write that container. Browsers have read
   * png icons for a decade and take this one from the link tag, but nothing
   * answers a bare /favicon.ico any more — a scraper that guesses that path
   * rather than reading the tag gets a 404.
   */
  { file: 'icon.png', dir: APP, size: 32, safeArea: 1, maskRadius: 0 },
];

/*
 * Apple's continuous corner, for one quarter: three cubic Béziers from the top
 * edge to the right edge, in multiples of the corner radius measured back from
 * the corner. These are the coefficients UIBezierPath uses for
 * roundedRect(cornerRadius:) since iOS 7, as PaintCode reconstructed them, with
 * the small asymmetry in their version evened out so the corner mirrors about
 * its diagonal. The icon mask is the same curve.
 */
const CORNER: [number, number][][] = [
  [[1.52866483, 0], [1.08849299, 0], [0.86840701, 0], [0.63149399, 0.07491100]],
  [[0.63149399, 0.07491100], [0.37282401, 0.16905301], [0.16905301, 0.37282401], [0.07491100, 0.63149399]],
  [[0.07491100, 0.63149399], [0, 0.86840701], [0, 1.08849299], [0, 1.52866483]],
];

function cubic(p: [number, number][], t: number): [number, number] {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [
    a * p[0][0] + b * p[1][0] + c * p[2][0] + d * p[3][0],
    a * p[0][1] + b * p[1][1] + c * p[2][1] + d * p[3][1],
  ];
}

/*
 * The mask's outline, as dense points running clockwise from the top edge.
 * Straight runs need only their ends; each corner is sampled finely enough
 * that the offset below is smooth at 180px.
 */
function maskOutline(size: number, radius: number): [number, number][] {
  const quarter: [number, number][] = [];
  for (const segment of CORNER) {
    for (let i = 0; i < 24; i++) quarter.push(cubic(segment, i / 24));
  }
  quarter.push([0, 1.52866483]);

  /* (dx, dy) in the corner's own frame, back from the corner, to the tile. */
  const corners: ((dx: number, dy: number) => [number, number])[] = [
    (dx, dy) => [size - dx * radius, dy * radius],
    (dx, dy) => [size - dy * radius, size - dx * radius],
    (dx, dy) => [dx * radius, size - dy * radius],
    (dx, dy) => [dy * radius, dx * radius],
  ];
  return corners.flatMap((place) => quarter.map(([dx, dy]) => place(dx, dy)));
}

/*
 * The keyline as an SVG path: every point of the mask moved inward along its
 * normal by the same distance, so the frame is the same width from the visible
 * edge along the flats and round the corners alike. The offset of this curve
 * is not itself a continuous-corner rectangle, which is why it is traced
 * rather than drawn as a smaller copy of the mask.
 */
function continuousKeyline(size: number, radius: number, distance: number) {
  const points = maskOutline(size, radius);
  const n = points.length;
  const inset = points.map((point, i) => {
    const prev = points[(i - 1 + n) % n];
    const next = points[(i + 1) % n];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const length = Math.hypot(tx, ty) || 1;
    /* Clockwise in screen coordinates, so the inward normal is (-ty, tx). */
    return [point[0] - (ty / length) * distance, point[1] + (tx / length) * distance];
  });
  return `M${inset.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L')}Z`;
}

function tile(size: number, safeArea: number, maskRadius: number) {
  const art = size * safeArea;
  const inset = (size - art) / 2;
  const keyline = inset + art * R.keylineInset * 2;
  const stroke = Math.max(2, art * R.keylineWidth * 1.8);

  const letters = {
    type: 'div',
    props: {
      style: {
        position: 'absolute',
        top: 0,
        left: 0,
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: PLATE_COLORS.white,
        fontFamily: 'Icon',
        /* Two characters, so it can be far larger than a full serial. */
        fontSize: art * 0.46,
        letterSpacing: art * 0.46 * R.serialTracking,
        lineHeight: 1,
      },
      children: 'VT',
    },
  };

  /*
   * Where the platform cuts its own shape, the keyline follows that shape.
   * Elsewhere the tile is shown square and the keyline keeps the plate's own
   * corner, as the plate component draws it.
   */
  const frame = maskRadius > 0
    ? {
      type: 'svg',
      props: {
        width: size,
        height: size,
        viewBox: `0 0 ${size} ${size}`,
        style: { position: 'absolute', top: 0, left: 0 },
        children: {
          type: 'path',
          props: {
            d: continuousKeyline(size, size * maskRadius, keyline + stroke / 2),
            fill: 'none',
            stroke: PLATE_COLORS.white,
            strokeWidth: stroke,
          },
        },
      },
    }
    : {
      type: 'div',
      props: {
        style: {
          position: 'absolute',
          top: keyline,
          left: keyline,
          right: keyline,
          bottom: keyline,
          border: `${stroke}px solid ${PLATE_COLORS.white}`,
          borderRadius: art * R.keylineRadius * 2,
        },
      },
    };

  return {
    type: 'div',
    props: {
      style: {
        width: size,
        height: size,
        display: 'flex',
        background: PLATE_COLORS.green,
      },
      children: [frame, letters],
    },
  };
}

async function main() {
  /*
   * The letters are set in a rounded face rather than the plate's Barlow, so
   * they sit with the soft corners of the home screen instead of against them.
   * Only this script reads the file, which is why it ships as TTF alone with
   * no woff2 beside it, subset to printable ASCII from the 3.5MB original.
   */
  const font = await readFile(join(process.cwd(), 'assets', 'fonts', 'MPLUSRounded1c-Bold.ttf'));

  for (const { file, dir, size, safeArea, maskRadius } of SIZES) {
    await mkdir(dir, { recursive: true });
    const svg = await satori(tile(size, safeArea, maskRadius) as never, {
      width: size,
      height: size,
      fonts: [{ name: 'Icon', data: font, weight: 700, style: 'normal' }],
    });

    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    await writeFile(join(dir, file), png);
    console.log(`${file}  ${size}x${size}`);
  }
}

main().catch((error: unknown) => {
  console.error('Icon generation failed:', error);
  process.exit(1);
});
