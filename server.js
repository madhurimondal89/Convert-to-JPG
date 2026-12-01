const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const archiver = require('archiver');
const path = require('path');

const app = express();
const port = process.env.PORT || 3000;

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25MB
const MAX_FILES = 20;

const storage = multer.memoryStorage();
const upload = multer({
    storage,
    limits: {
        fileSize: MAX_FILE_SIZE,
        files: MAX_FILES,
    },
});

const cspPolicy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://pagead2.googlesyndication.com https://partner.googleadservices.com https://tpc.googlesyndication.com https://www.googletagservices.com https://adservice.google.com https://*.googlesyndication.com https://*.google.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.google.com https://*.doubleclick.net",
    "frame-src 'self' https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://www.google.com https://*.googlesyndication.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
].join('; ');

app.disable('x-powered-by');

app.use((req, res, next) => {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', cspPolicy);
    next();
});

app.use(
    express.static(path.join(__dirname, 'public'), {
        setHeaders(res, filePath) {
            const ext = path.extname(filePath).toLowerCase();
            if (ext === '.html' || ext === '.xml' || ext === '.txt') {
                res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
            } else {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            }
        },
    })
);

function parseQuality(raw) {
    const parsed = parseInt(raw, 10);
    if (Number.isNaN(parsed)) return 90;
    return Math.min(100, Math.max(10, parsed));
}

function parseBackground(raw) {
    if (raw === 'black' || raw === '#000000') return '#000000';
    return '#ffffff';
}

async function convertToJpg(buffer, quality, background) {
    return sharp(buffer)
        .rotate()
        .flatten({ background })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
}

// Endpoint 1: Convert a single image to JPG
app.post('/convert-single', upload.single('image'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded.' });
    }

    const quality = parseQuality(req.body.quality);
    const background = parseBackground(req.body.background);

    try {
        const outputBuffer = await convertToJpg(req.file.buffer, quality, background);
        res.set('Content-Type', 'image/jpeg');
        res.send(outputBuffer);
    } catch (err) {
        console.error('Failed to convert file:', err);
        res.status(500).json({ error: 'Failed to convert the image.' });
    }
});

// Endpoint 2: Convert multiple images to JPG and stream as ZIP
app.post('/convert-and-zip', upload.array('images', MAX_FILES), async (req, res) => {
    if (!req.files || req.files.length === 0) {
        return res.status(400).json({ error: 'No files were uploaded.' });
    }

    const quality = parseQuality(req.body.quality);
    const background = parseBackground(req.body.background);

    const convertedEntries = [];
    const usedNames = new Set();

    for (const file of req.files) {
        try {
            const baseName = path.parse(file.originalname).name || 'image';
            let outputFileName = `${baseName}.jpg`;
            let counter = 1;
            while (usedNames.has(outputFileName)) {
                outputFileName = `${baseName}-${counter++}.jpg`;
            }
            usedNames.add(outputFileName);

            const outputBuffer = await convertToJpg(file.buffer, quality, background);
            convertedEntries.push({ name: outputFileName, buffer: outputBuffer });
        } catch (err) {
            console.error(`Failed to convert ${file.originalname}:`, err);
        }
    }

    if (convertedEntries.length === 0) {
        return res.status(500).json({ error: 'Failed to convert any of the uploaded images.' });
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename=converted-images.zip');

    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', (err) => {
        console.error('Archive error:', err);
        if (!res.headersSent) {
            res.status(500).json({ error: err.message });
        } else {
            res.end();
        }
    });
    archive.pipe(res);

    for (const entry of convertedEntries) {
        archive.append(entry.buffer, { name: entry.name });
    }

    await archive.finalize();
});

app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        return res.status(400).json({ error: err.message });
    }
    return next(err);
});

// Custom 404 handler
app.use((req, res) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
        res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
    } else {
        res.status(404).json({ error: 'Not found.' });
    }
});

app.listen(port, () => {
    console.log(`Server is running at http://localhost:${port}`);
});
