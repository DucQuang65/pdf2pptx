#!/usr/bin/env node

const { program } = require('commander');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

/**
 * Executes a shell command and returns a promise.
 */
function runCommand(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        console.log(`Running: ${command} ${args.join(' ')}`);
        const child = spawn(command, args, { stdio: 'inherit', shell: true, ...options });
        child.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`${command} failed with code ${code}`));
        });
    });
}

/**
 * Gets the total number of pages in a PDF.
 */
async function getPageCount(pdfPath) {
    return new Promise((resolve, reject) => {
        const child = spawn('pdfinfo', [pdfPath], { shell: true });
        let output = '';
        child.stdout.on('data', (data) => { output += data; });
        child.on('close', (code) => {
            if (code === 0) {
                const match = output.match(/Pages:\s+(\d+)/);
                resolve(match ? parseInt(match[1]) : 0);
            } else {
                reject(new Error('Failed to get PDF info'));
            }
        });
    });
}

/**
 * Detects if a PDF is image-only (scanned).
 */
async function isScannedPdf(pdfPath) {
    return new Promise((resolve) => {
        const child = spawn('pdffonts', [pdfPath], { shell: true });
        let lines = 0;
        child.stdout.on('data', (data) => {
            lines += data.toString().split('\n').length;
        });
        child.on('close', () => {
            // pdffonts returns a table. Header + separator = 2 lines.
            // If <= 2 lines, it's likely a scan.
            resolve(lines <= 3);
        });
    });
}

/**
 * Main conversion logic
 */
async function convertPdfToPptx(inputPath, options = {}) {
    const inputAbsPath = path.resolve(inputPath);
    const outputDir = options.outputDir ? path.resolve(options.outputDir) : path.dirname(inputAbsPath);
    const tempDir = path.join(outputDir, 'temp_conversion');

    try {
        // 1. Preparation
        if (!fs.existsSync(inputAbsPath)) {
            throw new Error(`File not found: ${inputPath}`);
        }
        await fs.promises.mkdir(tempDir, { recursive: true });

        const totalPages = await getPageCount(inputAbsPath).catch(() => 1);
        const isScan = await isScannedPdf(inputAbsPath).catch(() => false);
        
        if (isScan) console.log('PDF appears to be image-only (scanned). OCR will be applied.');

        // 2. Optimization
        const optimizedPdf = path.join(tempDir, 'optimized.pdf');
        console.log('--- Optimizing PDF with Ghostscript ---');
        try {
            await runCommand('gs', [
                '-sDEVICE=pdfwrite',
                '-dCompatibilityLevel=1.4',
                '-dPDFSETTINGS=/prepress',
                '-dEmbedAllFonts=true',
                '-dSubsetFonts=true',
                '-dNOPAUSE', '-dQUIET', '-dBATCH',
                `-sOutputFile="${optimizedPdf}"`,
                `"${inputAbsPath}"`
            ]);
        } catch (err) {
            console.warn('Ghostscript optimization failed, using original PDF.');
            await fs.promises.copyFile(inputAbsPath, optimizedPdf);
        }

        // 3. Splitting
        console.log('--- Splitting PDF into chunks ---');
        const pagesPerPart = options.pages || 25;
        // qpdf --split-pages is the easiest way
        await runCommand('qpdf', [
            `"${optimizedPdf}"`,
            '--split-pages',
            `--`,
            path.join(tempDir, 'part.pdf')
        ]);

        // 4. Conversion
        console.log('--- Converting parts to PPTX via LibreOffice ---');
        const parts = (await fs.promises.readdir(tempDir)).filter(f => f.startsWith('part') && f.endsWith('.pdf'));
        for (const part of parts) {
            const partPath = path.join(tempDir, part);
            
            if (isScan && !options.skipOcr) {
                console.log(`Applying OCR to ${part}...`);
                try {
                    await runCommand('ocrmypdf', ['--language', 'vie+eng', '--deskew', '--clean', `"${partPath}"`, `"${partPath}"`]);
                } catch (err) {
                    console.warn(`OCR failed for ${part}, continuing with original.`);
                }
            }

            await runCommand('libreoffice', [
                '--headless',
                '--convert-to', 'pptx',
                '--outdir', `"${tempDir}"`,
                `"${partPath}"`
            ]);
        }

        // 5. Merging
        console.log('--- Merging PPTX parts ---');
        const pptxParts = (await fs.promises.readdir(tempDir)).filter(f => f.startsWith('part') && f.endsWith('.pptx'));
        if (pptxParts.length > 0) {
            const mergeScript = path.join(__dirname, 'merge_pptx.py');
            const finalOutput = path.join(outputDir, options.outputName || 'final_presentation.pptx');
            try {
                await runCommand('python3', [
                    `"${mergeScript}"`,
                    `"${tempDir}"`,
                    `"${finalOutput}"`
                ]);
            } catch (err) {
                console.warn('Merge failed. Parts are available in temp folder.');
            }
        }

        console.log('--- Conversion Complete ---');
        return 'Success';
    } finally {
        if (options.cleanup) {
            console.log('Cleaning up temporary files...');
            await fs.promises.rm(tempDir, { recursive: true, force: true });
        }
    }
}

program
    .name('pdf2pptx')
    .description('High-performance PDF to PPTX converter')
    .version('1.0.0');

program
    .argument('<input>', 'Input PDF file')
    .option('-o, --output-dir <dir>', 'Output directory')
    .option('-p, --pages <number>', 'Pages per part', parseInt)
    .option('--no-cleanup', 'Do not delete temporary files')
    .action(async (input, options) => {
        try {
            await convertPdfToPptx(input, options);
        } catch (err) {
            console.error('Error:', err.message);
            process.exit(1);
        }
    });

function runCli(argv = process.argv) {
    return program.parseAsync(argv);
}

/* istanbul ignore next */
if (require.main === module) {
    runCli();
}

module.exports = { convertPdfToPptx, runCli };
