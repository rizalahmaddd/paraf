export const INK_COLORS = { black: '#111827', blue: '#1d3fb8' };
export const SIGNATURE_FONTS = ['Dancing Script', 'Caveat', 'Sacramento', 'Great Vibes'];

const AUTO_SMOOTH_STORAGE_KEY = 'paraf:auto-smooth';
const DEFAULT_MIN_WIDTH = 0.85;
const DEFAULT_MAX_WIDTH = 2.65;

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function smoothstep(edge0, edge1, x) {
    if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
}

function pointDistance(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
}

function lerpPoint(a, b, t) {
    return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        t: a.t + (b.t - a.t) * t,
        pressure: a.pressure + (b.pressure - a.pressure) * t,
    };
}

export function readAutoSmoothPreference() {
    try {
        const stored = localStorage.getItem(AUTO_SMOOTH_STORAGE_KEY);
        return stored === null ? true : stored === '1';
    } catch {
        return true;
    }
}

export function writeAutoSmoothPreference(enabled) {
    try {
        localStorage.setItem(AUTO_SMOOTH_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
        // Ignore storage errors in restricted browsing contexts.
    }
}

function dedupePoints(points, minStep = 0.9) {
    if (points.length <= 2) return points.slice();

    const result = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
        if (pointDistance(result[result.length - 1], points[i]) >= minStep) {
            result.push(points[i]);
        }
    }

    const last = points[points.length - 1];
    if (pointDistance(result[result.length - 1], last) >= 0.25 || result.length === 1) {
        result.push(last);
    } else {
        result[result.length - 1] = last;
    }

    return result;
}

/**
 * Finds sharp turning vertices (cusps in letters like A, M, R, Z) so curve
 * smoothing preserves intentional signature corners while removing jitter.
 */
function findCornerIndices(points) {
    const lastIndex = points.length - 1;
    if (lastIndex < 4) return [0, lastIndex];

    const arc = new Float64Array(points.length);
    for (let i = 1; i < points.length; i++) {
        arc[i] = arc[i - 1] + pointDistance(points[i - 1], points[i]);
    }

    const candidates = [];
    const windowDist = 8;

    for (let i = 1; i < lastIndex; i++) {
        let prev = i - 1;
        while (prev > 0 && arc[i] - arc[prev] < windowDist) prev--;

        let next = i + 1;
        while (next < lastIndex && arc[next] - arc[i] < windowDist) next++;

        const v1x = points[i].x - points[prev].x;
        const v1y = points[i].y - points[prev].y;
        const v2x = points[next].x - points[i].x;
        const v2y = points[next].y - points[i].y;
        const len1 = Math.hypot(v1x, v1y);
        const len2 = Math.hypot(v2x, v2y);

        if (len1 < 4 || len2 < 4) continue;

        const cosTheta = (v1x * v2x + v1y * v2y) / (len1 * len2);
        if (cosTheta < -0.2) {
            candidates.push({ index: i, score: cosTheta, s: arc[i] });
        }
    }

    const anchors = [0];
    let idx = 0;
    while (idx < candidates.length) {
        let sharpest = candidates[idx];
        let j = idx + 1;
        while (j < candidates.length && candidates[j].s - candidates[j - 1].s <= windowDist) {
            if (candidates[j].score < sharpest.score) {
                sharpest = candidates[j];
            }
            j++;
        }
        anchors.push(sharpest.index);
        idx = j;
    }

    anchors.push(lastIndex);
    return anchors;
}

function perpendicularDistance(point, lineStart, lineEnd) {
    const dx = lineEnd.x - lineStart.x;
    const dy = lineEnd.y - lineStart.y;
    const lengthSq = dx * dx + dy * dy;

    if (lengthSq < 1e-6) return pointDistance(point, lineStart);

    const t = clamp(((point.x - lineStart.x) * dx + (point.y - lineStart.y) * dy) / lengthSq, 0, 1);
    return Math.hypot(point.x - (lineStart.x + t * dx), point.y - (lineStart.y + t * dy));
}

function simplifyRdp(points, epsilon) {
    if (points.length <= 2) return points.slice();

    const keep = new Uint8Array(points.length);
    keep[0] = 1;
    keep[points.length - 1] = 1;

    const stack = [[0, points.length - 1]];
    while (stack.length > 0) {
        const [start, end] = stack.pop();
        let maxDist = 0;
        let maxIdx = -1;

        for (let i = start + 1; i < end; i++) {
            const d = perpendicularDistance(points[i], points[start], points[end]);
            if (d > maxDist) {
                maxDist = d;
                maxIdx = i;
            }
        }

        if (maxDist > epsilon && maxIdx !== -1) {
            keep[maxIdx] = 1;
            stack.push([start, maxIdx], [maxIdx, end]);
        }
    }

    const result = [];
    for (let i = 0; i < points.length; i++) {
        if (keep[i]) result.push(points[i]);
    }
    return result;
}

function chaikinSubdivide(points, iterations = 2) {
    let current = points;
    for (let iter = 0; iter < iterations; iter++) {
        if (current.length < 3) break;
        const next = [current[0]];
        for (let i = 0; i < current.length - 1; i++) {
            next.push(lerpPoint(current[i], current[i + 1], 0.25));
            next.push(lerpPoint(current[i], current[i + 1], 0.75));
        }
        next.push(current[current.length - 1]);
        current = next;
    }
    return current;
}

function gaussianSmooth(points, passes = 3) {
    if (points.length <= 2) return points.slice();

    let current = points.slice();
    for (let pass = 0; pass < passes; pass++) {
        const next = [current[0]];
        for (let i = 1; i < current.length - 1; i++) {
            const prev = current[i - 1];
            const curr = current[i];
            const after = current[i + 1];
            next.push({
                x: prev.x * 0.25 + curr.x * 0.5 + after.x * 0.25,
                y: prev.y * 0.25 + curr.y * 0.5 + after.y * 0.25,
                t: curr.t,
                pressure: prev.pressure * 0.25 + curr.pressure * 0.5 + after.pressure * 0.25,
            });
        }
        next.push(current[current.length - 1]);
        current = next;
    }

    return current;
}

/**
 * Refines a completed stroke: locks sharp corners, damps hand jitter with
 * Gaussian passes, strips redundant samples via RDP, and fits a smooth B-spline.
 */
export function smoothStrokePoints(points) {
    if (!points || points.length <= 2) return points ? points.slice() : [];

    const cleaned = dedupePoints(points, 1.0);
    if (cleaned.length <= 2) return cleaned;

    const anchors = findCornerIndices(cleaned);
    const refined = [];

    for (let k = 0; k < anchors.length - 1; k++) {
        const segment = cleaned.slice(anchors[k], anchors[k + 1] + 1);
        const denoised = gaussianSmooth(segment, 3);
        const simplified = simplifyRdp(denoised, 1.5);
        const curved = simplified.length >= 3 ? chaikinSubdivide(simplified, 2) : simplified;

        if (k === 0) {
            refined.push(...curved);
        } else {
            refined.push(...curved.slice(1));
        }
    }

    return dedupePoints(refined, 0.9);
}

function computeStrokeRadii(points, { minWidth = DEFAULT_MIN_WIDTH, maxWidth = DEFAULT_MAX_WIDTH, smooth = true } = {}) {
    const count = points.length;
    const arc = new Float64Array(count);
    const rawSpeeds = new Float64Array(count);

    for (let i = 1; i < count; i++) {
        const d = pointDistance(points[i - 1], points[i]);
        const dt = Math.max(points[i].t - points[i - 1].t, 4);
        arc[i] = arc[i - 1] + d;
        rawSpeeds[i] = d / dt;
    }
    rawSpeeds[0] = rawSpeeds[1] ?? 0;

    const totalLen = arc[count - 1];
    const hasStylusPressure = points.some((p) => p.pressure > 0 && p.pressure < 1 && Math.abs(p.pressure - 0.5) > 0.02);
    const speedWindow = smooth ? 3 : 1;
    const radii = new Float64Array(count);

    for (let i = 0; i < count; i++) {
        let weightedSpeed = 0;
        let weightSum = 0;
        for (let offset = -speedWindow; offset <= speedWindow; offset++) {
            const idx = clamp(i + offset, 0, count - 1);
            const weight = speedWindow + 1 - Math.abs(offset);
            weightedSpeed += rawSpeeds[idx] * weight;
            weightSum += weight;
        }
        const velocity = weightedSpeed / weightSum;
        const speedRatio = clamp(velocity / 1.35, 0, 1);
        const velocityWeight = 1 - Math.pow(speedRatio, 0.72);
        const pressureWeight = hasStylusPressure
            ? clamp(points[i].pressure, 0.08, 1) * 0.65 + velocityWeight * 0.35
            : velocityWeight;

        const prev = points[Math.max(0, i - 1)];
        const next = points[Math.min(count - 1, i + 1)];
        const tLen = Math.hypot(next.x - prev.x, next.y - prev.y) || 1;
        const ty = (next.y - prev.y) / tLen;
        const nibBias = 1 + 0.1 * clamp(ty, -1, 1);

        let r = (minWidth + (maxWidth - minWidth) * pressureWeight) * nibBias;
        r = clamp(r, minWidth * 0.85, maxWidth * 1.08);

        if (totalLen > 10) {
            const taperIn = Math.min(12, totalLen * 0.18);
            if (arc[i] < taperIn) {
                r *= 0.65 + 0.35 * smoothstep(0, taperIn, arc[i]);
            }

            const taperOut = Math.min(28, totalLen * 0.35);
            const remaining = totalLen - arc[i];
            if (remaining < taperOut) {
                r *= 0.24 + 0.76 * smoothstep(0, taperOut, remaining);
            }
        }

        radii[i] = Math.max(0.35, r);
    }

    if (count > 2) {
        const smoothed = new Float64Array(count);
        smoothed[0] = radii[0];
        smoothed[count - 1] = radii[count - 1];
        for (let i = 1; i < count - 1; i++) {
            smoothed[i] = radii[i - 1] * 0.25 + radii[i] * 0.5 + radii[i + 1] * 0.25;
        }
        return smoothed;
    }

    return radii;
}

function splitSmoothRuns(points, radii) {
    if (points.length <= 2) return [{ points, radii }];

    const runs = [];
    let runStart = 0;

    for (let i = 1; i < points.length - 1; i++) {
        const ax = points[i].x - points[i - 1].x;
        const ay = points[i].y - points[i - 1].y;
        const bx = points[i + 1].x - points[i].x;
        const by = points[i + 1].y - points[i].y;
        const aLen = Math.hypot(ax, ay);
        const bLen = Math.hypot(bx, by);

        if (aLen < 1e-4 || bLen < 1e-4) continue;

        // Split ribbon at tight turns so left/right offset normals never fold into a bowtie.
        const dot = (ax * bx + ay * by) / (aLen * bLen);
        if (dot < 0.25) {
            runs.push({
                points: points.slice(runStart, i + 1),
                radii: radii.slice(runStart, i + 1),
            });
            runStart = i;
        }
    }

    runs.push({
        points: points.slice(runStart),
        radii: radii.slice(runStart),
    });

    return runs;
}

function drawRibbonRun(ctx, points, radii) {
    const n = points.length;
    if (n === 0) return;
    if (n === 1) {
        ctx.beginPath();
        ctx.arc(points[0].x, points[0].y, radii[0], 0, Math.PI * 2);
        ctx.fill();
        return;
    }

    const left = new Array(n);
    const right = new Array(n);

    for (let i = 0; i < n; i++) {
        const prev = points[Math.max(0, i - 1)];
        const next = points[Math.min(n - 1, i + 1)];
        const dx = next.x - prev.x;
        const dy = next.y - prev.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const r = radii[i];

        left[i] = { x: points[i].x + nx * r, y: points[i].y + ny * r };
        right[i] = { x: points[i].x - nx * r, y: points[i].y - ny * r };
    }

    const last = n - 1;
    const endAngle = Math.atan2(left[last].y - points[last].y, left[last].x - points[last].x);
    const startAngle = Math.atan2(right[0].y - points[0].y, right[0].x - points[0].x);

    ctx.beginPath();
    ctx.moveTo(left[0].x, left[0].y);

    if (n === 2) {
        ctx.lineTo(left[1].x, left[1].y);
    } else {
        for (let i = 1; i < last; i++) {
            const mx = (left[i].x + left[i + 1].x) * 0.5;
            const my = (left[i].y + left[i + 1].y) * 0.5;
            ctx.quadraticCurveTo(left[i].x, left[i].y, mx, my);
        }
        ctx.lineTo(left[last].x, left[last].y);
    }

    ctx.arc(points[last].x, points[last].y, radii[last], endAngle, endAngle + Math.PI, true);

    if (n === 2) {
        ctx.lineTo(right[0].x, right[0].y);
    } else {
        for (let i = last - 1; i > 0; i--) {
            const mx = (right[i].x + right[i - 1].x) * 0.5;
            const my = (right[i].y + right[i - 1].y) * 0.5;
            ctx.quadraticCurveTo(right[i].x, right[i].y, mx, my);
        }
        ctx.lineTo(right[0].x, right[0].y);
    }

    ctx.arc(points[0].x, points[0].y, radii[0], startAngle, startAngle + Math.PI, true);
    ctx.closePath();
    ctx.fill();
}

export function drawFountainStroke(ctx, points, options = {}) {
    if (!points || points.length === 0) return;

    const { penColor = INK_COLORS.black, minWidth = DEFAULT_MIN_WIDTH, maxWidth = DEFAULT_MAX_WIDTH, smooth = true } = options;
    ctx.fillStyle = penColor;

    const cleaned = dedupePoints(points, 0.8);
    if (cleaned.length === 1 || (cleaned.length === 2 && pointDistance(cleaned[0], cleaned[1]) < 1.2)) {
        const dotRadius = (minWidth + maxWidth) * 0.42;
        ctx.beginPath();
        ctx.arc(cleaned[0].x, cleaned[0].y, dotRadius, 0, Math.PI * 2);
        ctx.fill();
        return;
    }

    const radii = computeStrokeRadii(cleaned, { minWidth, maxWidth, smooth });
    const runs = splitSmoothRuns(cleaned, radii);
    for (const run of runs) {
        drawRibbonRun(ctx, run.points, run.radii);
    }
}

class SmoothSignaturePad {
    constructor(canvas, options = {}) {
        this.canvas = canvas;
        this._ctx = canvas.getContext('2d');
        this._committedCanvas = document.createElement('canvas');
        this._committedCtx = this._committedCanvas.getContext('2d');

        this.penColor = options.penColor ?? INK_COLORS.black;
        this.minWidth = options.minWidth ?? DEFAULT_MIN_WIDTH;
        this.maxWidth = options.maxWidth ?? DEFAULT_MAX_WIDTH;
        this._autoSmooth = options.autoSmooth ?? true;

        this._strokes = [];
        this._activeStroke = null;
        this._activePointerId = null;
        this._filterX = 0;
        this._filterY = 0;
        this._rafId = null;
        this._ratio = 1;
        this._cssWidth = 0;
        this._cssHeight = 0;

        this._onPointerDown = this._handlePointerDown.bind(this);
        this._onPointerMove = this._handlePointerMove.bind(this);
        this._onPointerUp = this._handlePointerUp.bind(this);
        this._onTouchMove = this._handleTouchMove.bind(this);
        this._onWindowResize = this.resize.bind(this);

        this.on();
        this.resize();
    }

    get autoSmooth() {
        return this._autoSmooth;
    }

    set autoSmooth(value) {
        const next = Boolean(value);
        if (this._autoSmooth === next) return;
        this._autoSmooth = next;
        this.redraw();
    }

    setAutoSmooth(enabled) {
        this.autoSmooth = enabled;
    }

    on() {
        this.canvas.style.touchAction = 'none';
        this.canvas.style.userSelect = 'none';
        this.canvas.addEventListener('pointerdown', this._onPointerDown);
        this.canvas.addEventListener('pointermove', this._onPointerMove);
        this.canvas.addEventListener('pointerup', this._onPointerUp);
        this.canvas.addEventListener('pointercancel', this._onPointerUp);
        this.canvas.addEventListener('touchmove', this._onTouchMove, { passive: false });
        window.addEventListener('resize', this._onWindowResize);
    }

    off() {
        this.canvas.style.touchAction = 'auto';
        this.canvas.style.userSelect = 'auto';
        this.canvas.removeEventListener('pointerdown', this._onPointerDown);
        this.canvas.removeEventListener('pointermove', this._onPointerMove);
        this.canvas.removeEventListener('pointerup', this._onPointerUp);
        this.canvas.removeEventListener('pointercancel', this._onPointerUp);
        this.canvas.removeEventListener('touchmove', this._onTouchMove);
        window.removeEventListener('resize', this._onWindowResize);
        if (this._rafId !== null) {
            cancelAnimationFrame(this._rafId);
            this._rafId = null;
        }
    }

    isEmpty() {
        return this._strokes.length === 0 && !this._activeStroke;
    }

    clear() {
        this._strokes = [];
        this._activeStroke = null;
        this._activePointerId = null;
        this._clearCanvas(this._committedCtx, this._committedCanvas);
        this._clearCanvas(this._ctx, this.canvas);
    }

    toData() {
        return this._strokes.slice();
    }

    fromData(strokes = []) {
        this._strokes = Array.isArray(strokes) ? strokes.slice() : [];
        this._activeStroke = null;
        this._activePointerId = null;
        this.redraw();
    }

    resize() {
        const width = this.canvas.offsetWidth;
        const height = this.canvas.offsetHeight;
        if (!width || !height) return;

        const ratio = Math.max(window.devicePixelRatio || 1, 1);
        const pixelW = Math.round(width * ratio);
        const pixelH = Math.round(height * ratio);

        if (this._cssWidth === width && this._cssHeight === height && this._ratio === ratio && this.canvas.width === pixelW && this.canvas.height === pixelH) {
            return;
        }

        this._ratio = ratio;
        this._cssWidth = width;
        this._cssHeight = height;

        this.canvas.width = pixelW;
        this.canvas.height = pixelH;
        this._ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

        this._committedCanvas.width = pixelW;
        this._committedCanvas.height = pixelH;
        this._committedCtx.setTransform(ratio, 0, 0, ratio, 0, 0);

        this.redraw();
    }

    redraw() {
        this._clearCanvas(this._committedCtx, this._committedCanvas);
        for (const stroke of this._strokes) {
            this._drawStroke(this._committedCtx, stroke, this._autoSmooth);
        }
        this._renderFrame();
    }

    _clearCanvas(ctx, canvas) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
    }

    _drawStroke(ctx, stroke, smoothed) {
        let pts;
        if (smoothed) {
            stroke.smoothPoints ??= smoothStrokePoints(stroke.stabilizedPoints ?? stroke.rawPoints);
            pts = stroke.smoothPoints;
        } else {
            pts = stroke.rawPoints;
        }

        drawFountainStroke(ctx, pts, {
            penColor: stroke.penColor,
            minWidth: stroke.minWidth,
            maxWidth: stroke.maxWidth,
            smooth: smoothed,
        });
    }

    _renderFrame() {
        this._clearCanvas(this._ctx, this.canvas);

        if (this._committedCanvas.width > 0 && this._committedCanvas.height > 0) {
            this._ctx.save();
            this._ctx.setTransform(1, 0, 0, 1, 0, 0);
            this._ctx.drawImage(this._committedCanvas, 0, 0);
            this._ctx.restore();
        }

        if (this._activeStroke) {
            const livePoints = this._autoSmooth ? this._activeStroke.stabilizedPoints : this._activeStroke.rawPoints;
            drawFountainStroke(this._ctx, livePoints, {
                penColor: this._activeStroke.penColor,
                minWidth: this._activeStroke.minWidth,
                maxWidth: this._activeStroke.maxWidth,
                smooth: this._autoSmooth,
            });
        }
    }

    _scheduleRender() {
        if (this._rafId !== null) return;
        this._rafId = requestAnimationFrame(() => {
            this._rafId = null;
            this._renderFrame();
        });
    }

    _eventToPoint(event) {
        const rect = this.canvas.getBoundingClientRect();
        return {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
            t: event.timeStamp || performance.now(),
            pressure: typeof event.pressure === 'number' ? event.pressure : 0,
        };
    }

    _handleTouchMove(event) {
        if (this._activeStroke && event.cancelable) {
            event.preventDefault();
        }
    }

    _handlePointerDown(event) {
        if (!event.isPrimary || this._activeStroke) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;

        this.resize();
        event.preventDefault();
        try {
            this.canvas.setPointerCapture(event.pointerId);
        } catch {
            // Synthetic or unsupported pointer capture can be ignored safely.
        }

        const point = this._eventToPoint(event);
        this._activePointerId = event.pointerId;
        this._filterX = point.x;
        this._filterY = point.y;

        this._activeStroke = {
            penColor: this.penColor,
            minWidth: this.minWidth,
            maxWidth: this.maxWidth,
            rawPoints: [point],
            stabilizedPoints: [point],
            smoothPoints: null,
        };

        this._renderFrame();
    }

    _appendPointerSample(event) {
        const stroke = this._activeStroke;
        if (!stroke) return;

        const point = this._eventToPoint(event);
        const lastRaw = stroke.rawPoints[stroke.rawPoints.length - 1];
        const dRaw = pointDistance(lastRaw, point);

        if (dRaw < 1.0) return;

        stroke.rawPoints.push(point);

        const dt = Math.max(point.t - lastRaw.t, 4);
        const speed = dRaw / dt;
        // Slow motion gets heavier jitter damping; fast flicks stay responsive.
        const alpha = clamp(0.28 + speed * 0.35, 0.28, 0.78);

        this._filterX += alpha * (point.x - this._filterX);
        this._filterY += alpha * (point.y - this._filterY);

        const lastStab = stroke.stabilizedPoints[stroke.stabilizedPoints.length - 1];
        if (Math.hypot(this._filterX - lastStab.x, this._filterY - lastStab.y) >= 1.2) {
            stroke.stabilizedPoints.push({
                x: this._filterX,
                y: this._filterY,
                t: point.t,
                pressure: point.pressure,
            });
        }
    }

    _handlePointerMove(event) {
        if (!this._activeStroke || event.pointerId !== this._activePointerId) return;
        if (event.pointerType === 'mouse' && (event.buttons & 1) !== 1) {
            this._handlePointerUp(event);
            return;
        }

        event.preventDefault();
        const samples = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [event];
        const list = samples.length > 0 ? samples : [event];
        for (const sample of list) {
            this._appendPointerSample(sample);
        }

        this._scheduleRender();
    }

    _handlePointerUp(event) {
        if (!this._activeStroke || event.pointerId !== this._activePointerId) return;

        event.preventDefault();
        try {
            if (this.canvas.hasPointerCapture?.(event.pointerId)) {
                this.canvas.releasePointerCapture(event.pointerId);
            }
        } catch {
            // Ignore release errors when pointer was cancelled.
        }

        const endPoint = this._eventToPoint(event);
        const stroke = this._activeStroke;
        const lastRaw = stroke.rawPoints[stroke.rawPoints.length - 1];
        if (pointDistance(lastRaw, endPoint) >= 0.8) {
            stroke.rawPoints.push(endPoint);
        }

        // Pull stabilized tail closer to release point so strokes finish where lifted.
        const lastStab = stroke.stabilizedPoints[stroke.stabilizedPoints.length - 1];
        if (stroke.stabilizedPoints.length > 1 && pointDistance(lastStab, endPoint) >= 1.2) {
            stroke.stabilizedPoints.push({
                x: lastStab.x + (endPoint.x - lastStab.x) * 0.72,
                y: lastStab.y + (endPoint.y - lastStab.y) * 0.72,
                t: endPoint.t,
                pressure: endPoint.pressure,
            });
        }

        stroke.smoothPoints = smoothStrokePoints(stroke.stabilizedPoints);
        this._strokes.push(stroke);
        this._activeStroke = null;
        this._activePointerId = null;

        if (this._rafId !== null) {
            cancelAnimationFrame(this._rafId);
            this._rafId = null;
        }

        this._drawStroke(this._committedCtx, stroke, this._autoSmooth);
        this._renderFrame();
    }
}

/**
 * Crops transparent margins so the signature fills its box when stamped on the PDF.
 */
export function trimCanvas(source, padding = 8) {
    const context = source.getContext('2d', { willReadFrequently: true });
    const { width, height } = source;
    const data = context.getImageData(0, 0, width, height).data;
    let top = height;
    let left = width;
    let right = -1;
    let bottom = -1;

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4 + 3] > 8) {
                if (x < left) left = x;
                if (x > right) right = x;
                if (y < top) top = y;
                if (y > bottom) bottom = y;
            }
        }
    }

    if (right < 0) return null;

    left = Math.max(0, left - padding);
    top = Math.max(0, top - padding);
    right = Math.min(width - 1, right + padding);
    bottom = Math.min(height - 1, bottom + padding);

    const output = document.createElement('canvas');
    output.width = right - left + 1;
    output.height = bottom - top + 1;
    output.getContext('2d').drawImage(source, left, top, output.width, output.height, 0, 0, output.width, output.height);

    return output;
}

function downscale(canvas, maxSide = 1200) {
    const ratio = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
    if (ratio === 1) return canvas;
    const output = document.createElement('canvas');
    output.width = Math.round(canvas.width * ratio);
    output.height = Math.round(canvas.height * ratio);
    output.getContext('2d').drawImage(canvas, 0, 0, output.width, output.height);
    return output;
}

export function createPad(canvas, color, options = {}) {
    return new SmoothSignaturePad(canvas, {
        minWidth: DEFAULT_MIN_WIDTH,
        maxWidth: DEFAULT_MAX_WIDTH,
        penColor: color,
        autoSmooth: options.autoSmooth ?? readAutoSmoothPreference(),
    });
}

export function resizePad(canvas, pad) {
    pad?.resize();
}

export function padToPng(canvas, pad) {
    if (pad.isEmpty()) return null;
    const trimmed = trimCanvas(canvas);
    return trimmed ? downscale(trimmed).toDataURL('image/png') : null;
}

export async function typedToPng(text, font, color) {
    const value = text.trim();
    if (!value) return null;

    await document.fonts.load(`96px "${font}"`, value);

    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.font = `96px "${font}"`;
    const metrics = context.measureText(value);
    canvas.width = Math.ceil(metrics.width) + 80;
    canvas.height = 200;
    context.font = `96px "${font}"`;
    context.fillStyle = color;
    context.textBaseline = 'middle';
    context.fillText(value, 40, 100);

    const trimmed = trimCanvas(canvas);
    return trimmed ? downscale(trimmed).toDataURL('image/png') : null;
}

/**
 * Photo of a signature on paper -> transparent PNG: grayscale, stretch the contrast between
 * paper and ink, then turn the paper (bright pixels) transparent.
 */
export async function photoToPng(file, color) {
    const bitmap = await createImageBitmap(file);
    const ratio = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * ratio);
    canvas.height = Math.round(bitmap.height * ratio);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();

    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    const pixels = image.data;
    const histogram = new Uint32Array(256);
    const luminance = new Uint8ClampedArray(pixels.length / 4);

    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
        const alpha = pixels[i + 3] / 255;
        const lum = (0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]) * alpha + 255 * (1 - alpha);
        luminance[p] = lum;
        histogram[luminance[p]]++;
    }

    const percentile = (fraction) => {
        const target = luminance.length * fraction;
        let sum = 0;
        for (let value = 0; value < 256; value++) {
            sum += histogram[value];
            if (sum >= target) return value;
        }
        return 255;
    };

    const ink = percentile(0.02);
    const paper = percentile(0.6);
    const range = Math.max(paper - ink, 24);
    const [r, g, b] = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));

    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
        const normalized = Math.min(Math.max((luminance[p] - ink) / range, 0), 1);
        const darkness = 1 - normalized;
        pixels[i] = r;
        pixels[i + 1] = g;
        pixels[i + 2] = b;
        pixels[i + 3] = darkness < 0.18 ? 0 : Math.round(Math.min(1, darkness * 1.35) * 255);
    }

    context.putImageData(image, 0, 0);
    const trimmed = trimCanvas(canvas);
    return trimmed ? downscale(trimmed).toDataURL('image/png') : null;
}
