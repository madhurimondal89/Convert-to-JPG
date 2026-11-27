document.addEventListener('DOMContentLoaded', () => {
    const MAX_FILES = 20;
    const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25MB per file

    // DOM Element References
    const dropZone = document.getElementById('drop-zone');
    const fileInput = document.getElementById('file-input');
    const uploadFeedback = document.getElementById('upload-feedback');
    const controlsArea = document.getElementById('controls-area');
    const bgSelect = document.getElementById('bg-select');
    const qualityControl = document.getElementById('quality-control');
    const qualitySlider = document.getElementById('quality-slider');
    const qualityValue = document.getElementById('quality-value');
    const convertAllBtn = document.getElementById('convert-all-btn');
    const fileListSection = document.getElementById('file-list-section');
    const previewContainer = document.getElementById('preview-container');
    const footerActions = document.getElementById('footer-actions');
    const downloadAllBtn = document.getElementById('download-all-btn');
    const clearAllBtn = document.getElementById('clear-all-btn');
    const template = document.getElementById('file-preview-template');

    const filesMap = new Map();

    // --- Event Listeners Setup ---
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName =>
        dropZone.addEventListener(eventName, preventDefaults, false)
    );
    ['dragenter', 'dragover'].forEach(eventName =>
        dropZone.addEventListener(eventName, () => dropZone.classList.add('drag-over'), false)
    );
    ['dragleave', 'drop'].forEach(eventName =>
        dropZone.addEventListener(eventName, () => dropZone.classList.remove('drag-over'), false)
    );
    dropZone.addEventListener('drop', handleDrop, false);
    dropZone.addEventListener('click', () => fileInput.click());
    dropZone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInput.click();
        }
    });
    fileInput.addEventListener('change', (e) => {
        handleFiles(e.target.files);
        fileInput.value = '';
    });
    bgSelect.addEventListener('change', handleSettingsChange);
    qualitySlider.addEventListener('input', handleQualityInput);
    qualitySlider.addEventListener('change', handleSettingsChange);
    convertAllBtn.addEventListener('click', convertAllFiles);
    clearAllBtn.addEventListener('click', clearAllFiles);
    downloadAllBtn.addEventListener('click', downloadAllAsZip);

    // --- Helpers ---
    function preventDefaults(e) {
        e.preventDefault();
        e.stopPropagation();
    }

    function handleDrop(e) {
        handleFiles(e.dataTransfer.files);
    }

    function isSupportedImage(file) {
        if (file.type && file.type.startsWith('image/')) return true;
        return /\.(png|gif|webp|tiff?|svg|bmp|avif|heic|heif|jpe?g)$/i.test(file.name);
    }

    function formatFileSize(bytes) {
        if (bytes < 1024 * 1024) {
            return `${Math.max(1, Math.round(bytes / 1024))} KB`;
        }
        return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
    }

    function showFeedback(message, isInfo = false) {
        if (!message) {
            uploadFeedback.textContent = '';
            uploadFeedback.classList.add('hidden');
            uploadFeedback.classList.remove('is-info');
            return;
        }
        uploadFeedback.textContent = message;
        uploadFeedback.classList.remove('hidden');
        uploadFeedback.classList.toggle('is-info', isInfo);
    }

    function revokeItemUrl(fileData) {
        if (fileData && fileData.objectUrl) {
            URL.revokeObjectURL(fileData.objectUrl);
            fileData.objectUrl = null;
        }
    }

    // --- Client-Side Image Encoder (100% Browser) ---
    function loadImage(file) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                URL.revokeObjectURL(url);
                resolve(img);
            };
            img.onerror = (err) => {
                URL.revokeObjectURL(url);
                reject(err);
            };
            img.src = url;
        });
    }

    function canvasToBlob(canvas, mimeType, quality) {
        return new Promise((resolve, reject) => {
            canvas.toBlob(
                (blob) => {
                    if (blob) resolve(blob);
                    else reject(new Error(`Browser could not encode ${mimeType}`));
                },
                mimeType,
                quality
            );
        });
    }

    async function convertImageInBrowser(file, qualityPercent = 90, background = 'white') {
        const img = await loadImage(file);
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width || 1024;
        canvas.height = img.naturalHeight || img.height || 1024;

        const ctx = canvas.getContext('2d');
        ctx.fillStyle = background === 'black' ? '#000000' : '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        return canvasToBlob(canvas, 'image/jpeg', qualityPercent / 100);
    }

    async function convertImageViaServerFallback(file, qualityPercent, background) {
        const formData = new FormData();
        formData.append('image', file);
        formData.append('quality', String(qualityPercent));
        formData.append('background', background);

        const response = await fetch('/convert-single', { method: 'POST', body: formData });
        if (!response.ok) {
            let errMsg = 'Conversion failed';
            try {
                const errBody = await response.json();
                if (errBody && errBody.error) errMsg = errBody.error;
            } catch (_) {
                // ignore JSON parse failure
            }
            throw new Error(errMsg);
        }
        return response.blob();
    }

    // Pure-JS Uncompressed ZIP Builder (100% Browser)
    const crcTable = (() => {
        const table = new Uint32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) {
                c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            }
            table[n] = c >>> 0;
        }
        return table;
    })();

    function crc32(bytes) {
        let c = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) {
            c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
        }
        return (c ^ 0xffffffff) >>> 0;
    }

    async function createZipBlob(entries) {
        const encoder = new TextEncoder();
        const parts = [];
        const centralDir = [];
        let offset = 0;

        for (const entry of entries) {
            const nameBytes = encoder.encode(entry.name);
            const dataBytes = new Uint8Array(await entry.blob.arrayBuffer());
            const crc = crc32(dataBytes);
            const size = dataBytes.length;

            const localHeader = new ArrayBuffer(30 + nameBytes.length);
            const lv = new DataView(localHeader);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(6, 0x0800, true); // UTF-8
            lv.setUint16(8, 0, true);      // Store (no compression)
            lv.setUint16(10, 0, true);
            lv.setUint16(12, 0, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, size, true);
            lv.setUint32(22, size, true);
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);
            new Uint8Array(localHeader, 30).set(nameBytes);

            parts.push(localHeader, dataBytes);

            const cdHeader = new ArrayBuffer(46 + nameBytes.length);
            const cv = new DataView(cdHeader);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, 0, true);
            cv.setUint16(14, 0, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, size, true);
            cv.setUint32(24, size, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);
            cv.setUint16(32, 0, true);
            cv.setUint16(34, 0, true);
            cv.setUint16(36, 0, true);
            cv.setUint32(38, 0, true);
            cv.setUint32(42, offset, true);
            new Uint8Array(cdHeader, 46).set(nameBytes);

            centralDir.push(cdHeader);
            offset += localHeader.byteLength + dataBytes.byteLength;
        }

        let cdSize = 0;
        for (const cd of centralDir) {
            parts.push(cd);
            cdSize += cd.byteLength;
        }

        const eocd = new ArrayBuffer(22);
        const ev = new DataView(eocd);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, entries.length, true);
        ev.setUint16(10, entries.length, true);
        ev.setUint32(12, cdSize, true);
        ev.setUint32(16, offset, true);
        ev.setUint16(20, 0, true);
        parts.push(eocd);

        return new Blob(parts, { type: 'application/zip' });
    }

    // --- Core UI Functions ---
    function handleFiles(files) {
        showFeedback('');
        const skippedReasons = [];

        for (const file of files) {
            if (filesMap.size >= MAX_FILES) {
                skippedReasons.push(`Maximum ${MAX_FILES} files allowed per batch.`);
                break;
            }
            if (!isSupportedImage(file)) {
                skippedReasons.push(`${file.name} is not a supported image file.`);
                continue;
            }
            if (file.size > MAX_FILE_SIZE) {
                skippedReasons.push(`${file.name} exceeds the 25MB limit.`);
                continue;
            }

            const fileId = `${file.name}-${file.lastModified}-${file.size}`;
            if (!filesMap.has(fileId)) {
                filesMap.set(fileId, {
                    file,
                    status: 'pending',
                    objectUrl: null,
                    blob: null,
                });
                createFilePreview(file, fileId);
            }
        }

        if (skippedReasons.length > 0) {
            showFeedback(skippedReasons[0]);
        }
        updateUIState();
    }

    function createFilePreview(file, fileId) {
        const clone = template.content.cloneNode(true);
        const fileItem = clone.querySelector('.file-item');
        fileItem.dataset.id = fileId;

        const thumb = fileItem.querySelector('.thumbnail');
        const reader = new FileReader();
        reader.onload = () => {
            thumb.src = reader.result;
        };
        reader.readAsDataURL(file);

        fileItem.querySelector('.file-name').textContent = file.name;
        fileItem.querySelector('.file-size').textContent = formatFileSize(file.size);

        const removeBtn = fileItem.querySelector('.remove-file-btn');
        removeBtn.addEventListener('click', () => removeSingleFile(fileId));

        previewContainer.appendChild(clone);
    }

    function removeSingleFile(fileId) {
        const fileData = filesMap.get(fileId);
        if (fileData) {
            revokeItemUrl(fileData);
            filesMap.delete(fileId);
        }
        const fileItem = previewContainer.querySelector(`[data-id="${CSS.escape(fileId)}"]`);
        if (fileItem) fileItem.remove();
        if (filesMap.size === 0) {
            showFeedback('');
        }
        updateUIState();
    }

    function handleQualityInput() {
        const q = parseInt(qualitySlider.value, 10);
        qualityValue.textContent = `${q}%`;
    }

    function handleSettingsChange() {
        let resetAny = false;

        filesMap.forEach((fileData, fileId) => {
            if (fileData.status === 'success') {
                revokeItemUrl(fileData);
                fileData.status = 'pending';
                fileData.blob = null;
                resetAny = true;

                const fileItem = previewContainer.querySelector(`[data-id="${CSS.escape(fileId)}"]`);
                if (fileItem) {
                    const statusText = fileItem.querySelector('.file-status-text');
                    const progressBarContainer = fileItem.querySelector('.progress-bar-container');
                    const progressBarFill = fileItem.querySelector('.progress-bar-fill');
                    const downloadBtn = fileItem.querySelector('.download-single-btn');
                    const errorIcon = fileItem.querySelector('.error-icon');

                    statusText.textContent = 'Waiting to convert';
                    statusText.classList.remove('is-success', 'is-error');
                    progressBarContainer.style.display = 'none';
                    progressBarFill.style.transform = 'scaleX(0)';
                    if (downloadBtn) downloadBtn.remove();
                    if (errorIcon) errorIcon.remove();
                }
            }
        });

        if (resetAny) {
            showFeedback('Settings updated. Click Convert to re-process.', true);
        }
        updateUIState();
    }

    async function convertAllFiles() {
        showFeedback('');
        convertAllBtn.disabled = true;
        const qualityPercent = parseInt(qualitySlider.value, 10);
        const background = bgSelect.value;
        const convertBtnSpan = convertAllBtn.querySelector('span');
        convertBtnSpan.textContent = 'Converting...';

        const entriesToConvert = Array.from(filesMap.entries())
            .filter(([, data]) => data.status === 'pending' || data.status === 'error');

        for (const [fileId, data] of entriesToConvert) {
            await convertSingleFile(fileId, data, qualityPercent, background);
        }

        convertAllBtn.disabled = false;
        convertBtnSpan.textContent = 'Convert';
        updateUIState();
    }

    async function convertSingleFile(fileId, fileData, qualityPercent, background) {
        const fileItem = previewContainer.querySelector(`[data-id="${CSS.escape(fileId)}"]`);
        if (!fileItem) return;

        const statusText = fileItem.querySelector('.file-status-text');
        const progressBarContainer = fileItem.querySelector('.progress-bar-container');
        const progressBarFill = fileItem.querySelector('.progress-bar-fill');
        const fileAction = fileItem.querySelector('.file-action');

        try {
            statusText.textContent = 'Converting to JPG...';
            statusText.classList.remove('is-success', 'is-error');
            progressBarContainer.style.display = 'block';
            await new Promise(resolve => setTimeout(resolve, 20));
            progressBarFill.style.transform = 'scaleX(0.5)';

            let blob;
            try {
                blob = await convertImageInBrowser(fileData.file, qualityPercent, background);
            } catch (_) {
                // Fallback to server only for formats browsers cannot natively decode (e.g. TIFF)
                blob = await convertImageViaServerFallback(fileData.file, qualityPercent, background);
            }
            revokeItemUrl(fileData);
            const url = URL.createObjectURL(blob);

            fileData.status = 'success';
            fileData.blob = blob;
            fileData.objectUrl = url;

            progressBarFill.style.transform = 'scaleX(1)';
            statusText.textContent = `JPG ready (${formatFileSize(blob.size)})`;
            statusText.classList.add('is-success');

            const oldDownload = fileAction.querySelector('.download-single-btn');
            if (oldDownload) oldDownload.remove();
            const oldError = fileAction.querySelector('.error-icon');
            if (oldError) oldError.remove();

            const baseName = fileData.file.name.replace(/\.[^/.]+$/, '') || 'image';
            const downloadBtn = document.createElement('a');
            downloadBtn.href = url;
            downloadBtn.download = `${baseName}.jpg`;
            downloadBtn.className = 'download-single-btn';
            downloadBtn.textContent = 'Download';

            const removeBtn = fileAction.querySelector('.remove-file-btn');
            fileAction.insertBefore(downloadBtn, removeBtn);
        } catch (error) {
            fileData.status = 'error';
            progressBarContainer.style.display = 'none';
            progressBarFill.style.transform = 'scaleX(0)';
            statusText.textContent = error.message || 'Conversion failed';
            statusText.classList.add('is-error');

            const oldDownload = fileAction.querySelector('.download-single-btn');
            if (oldDownload) oldDownload.remove();
            const oldError = fileAction.querySelector('.error-icon');
            if (oldError) oldError.remove();

            const errorSpan = document.createElement('span');
            errorSpan.innerHTML = `<svg class="status-icon error-icon" aria-label="Conversion failed" xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`;
            const removeBtn = fileAction.querySelector('.remove-file-btn');
            fileAction.insertBefore(errorSpan.firstElementChild, removeBtn);
        }
    }

    function clearAllFiles() {
        filesMap.forEach(revokeItemUrl);
        filesMap.clear();
        previewContainer.innerHTML = '';
        fileInput.value = '';
        showFeedback('');
        updateUIState();
    }

    async function downloadAllAsZip() {
        const entries = [];
        const usedNames = new Set();

        filesMap.forEach(data => {
            if (data.status === 'success' && data.blob) {
                const baseName = data.file.name.replace(/\.[^/.]+$/, '') || 'image';
                let fileName = `${baseName}.jpg`;
                let counter = 1;
                while (usedNames.has(fileName)) {
                    fileName = `${baseName}-${counter++}.jpg`;
                }
                usedNames.add(fileName);
                entries.push({ name: fileName, blob: data.blob });
            }
        });

        if (entries.length === 0) return;

        downloadAllBtn.disabled = true;
        const originalLabel = downloadAllBtn.textContent;
        downloadAllBtn.textContent = 'Preparing ZIP...';

        try {
            const zipBlob = await createZipBlob(entries);
            const url = URL.createObjectURL(zipBlob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'converted-images.zip';
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (error) {
            showFeedback('Could not create the ZIP archive. Please try downloading files individually.');
        } finally {
            downloadAllBtn.disabled = false;
            downloadAllBtn.textContent = originalLabel;
        }
    }

    function updateUIState() {
        const hasFiles = filesMap.size > 0;
        controlsArea.classList.toggle('hidden', !hasFiles);
        qualityControl.classList.toggle('hidden', !hasFiles);
        fileListSection.classList.toggle('hidden', !hasFiles);

        const hasPendingOrError = Array.from(filesMap.values()).some(
            d => d.status === 'pending' || d.status === 'error'
        );
        convertAllBtn.disabled = !hasFiles || !hasPendingOrError;

        const successfulConversions = Array.from(filesMap.values()).filter(
            d => d.status === 'success'
        ).length;
        footerActions.classList.toggle('hidden', !hasFiles);
        downloadAllBtn.classList.toggle('hidden', successfulConversions < 2);
    }
});
