const { convertPdfToPptx, runCli } = require('./convert');
const fs = require('fs');
const child_process = require('child_process');

jest.mock('fs', () => {
    const original = jest.requireActual('fs');
    return {
        ...original,
        existsSync: jest.fn(),
        promises: {
            mkdir: jest.fn(),
            copyFile: jest.fn(),
            readdir: jest.fn(),
            rm: jest.fn(),
            readFile: jest.fn(),
            writeFile: jest.fn()
        }
    };
});

jest.mock('child_process');

const makeChild = (code = 0, stdoutChunks = []) => ({
    stdout: {
        on: jest.fn((event, cb) => {
            if (event === 'data') {
                stdoutChunks.forEach((chunk) => cb(Buffer.from(chunk)));
            }
        })
    },
    stderr: { on: jest.fn() },
    on: jest.fn((event, cb) => {
        if (event === 'close') cb(code);
    })
});

const setupSpawnMock = (overrides = {}) => {
    const config = {
        gsCode: 0,
        qpdfCode: 0,
        ocrCode: 0,
        libreofficeCode: 0,
        pythonCode: 0,
        pdfinfoCode: 0,
        pdffontsCode: 0,
        pdfinfoOutput: 'Pages: 2\n',
        pdffontsOutput: 'name\n----\nfont1\nfont2\n',
        throwOn: new Set(),
        ...overrides
    };

    child_process.spawn.mockImplementation((command) => {
        if (config.throwOn.has(command)) {
            throw new Error('spawn failed for ' + command);
        }
        if (command === 'pdfinfo') {
            return makeChild(config.pdfinfoCode, [config.pdfinfoOutput]);
        }
        if (command === 'pdffonts') {
            return makeChild(config.pdffontsCode, [config.pdffontsOutput]);
        }
        if (command === 'gs') return makeChild(config.gsCode);
        if (command === 'qpdf') return makeChild(config.qpdfCode);
        if (command === 'ocrmypdf') return makeChild(config.ocrCode);
        if (command === 'libreoffice') return makeChild(config.libreofficeCode);
        if (command === 'python3') return makeChild(config.pythonCode);
        return makeChild(0);
    });
};

const mockParts = (pdfParts, pptxParts) => {
    fs.promises.readdir.mockResolvedValueOnce(pdfParts).mockResolvedValueOnce(pptxParts);
};

describe('convertPdfToPptx', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        setupSpawnMock();
        
        fs.existsSync.mockReturnValue(true);
        fs.promises.mkdir.mockResolvedValue();
        fs.promises.copyFile.mockResolvedValue();
        fs.promises.readdir.mockResolvedValue([]);
        fs.promises.rm.mockResolvedValue();
        fs.promises.readFile.mockResolvedValue(Buffer.from(''));
        fs.promises.writeFile.mockResolvedValue();

        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('rejects if file does not exist', async () => {
        fs.existsSync.mockReturnValue(false);
        await expect(convertPdfToPptx('missing.pdf')).rejects.toThrow('File not found: missing.pdf');
    });

    it('converts a non-scanned PDF using defaults', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        setupSpawnMock({
            pdfinfoOutput: 'Pages: 5\n',
            pdffontsOutput: 'name\n----\nfont1\nfont2\nfont3\n'
        });

        const result = await convertPdfToPptx('exists.pdf');
        expect(result).toBe('Success');
    });

    it('converts with explicit output options and cleanup', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);

        const result = await convertPdfToPptx('exists.pdf', {
            outputDir: 'out',
            outputName: 'custom.pptx',
            pages: 10,
            cleanup: true
        });
        expect(result).toBe('Success');
        expect(fs.promises.rm).toHaveBeenCalled();
    });

    it('rejects on qpdf conversion failure', async () => {
        setupSpawnMock({ qpdfCode: 1 });
        await expect(convertPdfToPptx('exists.pdf')).rejects.toThrow('qpdf failed with code 1');
    });

    it('falls back when Ghostscript fails', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        setupSpawnMock({ gsCode: 1 });

        const result = await convertPdfToPptx('exists.pdf');
        expect(result).toBe('Success');
        expect(fs.promises.copyFile).toHaveBeenCalled();
    });

    it('handles scanned PDFs and OCR failure', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        setupSpawnMock({
            pdffontsOutput: 'name\n----\n',
            ocrCode: 1
        });

        const result = await convertPdfToPptx('scan.pdf');
        expect(result).toBe('Success');
        const spawnCalls = child_process.spawn.mock.calls;
        expect(spawnCalls.some(call => call[0] === 'ocrmypdf')).toBe(true);
    });

    it('skips OCR when explicitly disabled', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        setupSpawnMock({ pdffontsOutput: 'name\n----\n' });

        const result = await convertPdfToPptx('scan.pdf', { skipOcr: true });
        expect(result).toBe('Success');
        const spawnCalls = child_process.spawn.mock.calls;
        expect(spawnCalls.some(call => call[0] === 'ocrmypdf')).toBe(false);
    });

    it('continues when merge step fails', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        setupSpawnMock({ pythonCode: 1 });

        const result = await convertPdfToPptx('exists.pdf');
        expect(result).toBe('Success');
    });

    it('skips merge when no pptx parts exist', async () => {
        fs.promises.readdir
            .mockResolvedValueOnce(['part.001.pdf'])
            .mockResolvedValueOnce([]);

        const result = await convertPdfToPptx('exists.pdf');
        expect(result).toBe('Success');
        const spawnCalls = child_process.spawn.mock.calls;
        expect(spawnCalls.some(call => call[0] === 'python3')).toBe(false);
    });

    it('skips merge when pptx parts exist but are filtered out', async () => {
        mockParts(['part.001.pdf'], ['not-a-part.txt']);

        const result = await convertPdfToPptx('exists.pdf');
        expect(result).toBe('Success');
        const spawnCalls = child_process.spawn.mock.calls;
        expect(spawnCalls.some(call => call[0] === 'python3')).toBe(false);
    });

    it('cleans up temp files when cleanup is enabled', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);

        const result = await convertPdfToPptx('exists.pdf', { cleanup: true });
        expect(result).toBe('Success');
        expect(fs.promises.rm).toHaveBeenCalled();
    });

    it('safely handles Unicode file paths', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        const unicodePath = 'Nhóm 03-Thành Phố.pdf';

        const result = await convertPdfToPptx(unicodePath);
        expect(result).toBe('Success');
        expect(child_process.spawn).toHaveBeenCalledWith(
            expect.any(String),
            expect.arrayContaining([expect.stringContaining(unicodePath)]),
            expect.any(Object)
        );
    });

    it('uses fallback values when pdfinfo/pdffonts fail', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        setupSpawnMock({
            pdfinfoCode: 1,
            throwOn: new Set(['pdffonts'])
        });

        const result = await convertPdfToPptx('exists.pdf');
        expect(result).toBe('Success');
    });

    it('handles unexpected pdfinfo output and boundary scan detection', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        setupSpawnMock({
            pdfinfoOutput: 'Unexpected format',
            pdffontsOutput: 'line1\nline2\n'
        });

        const result = await convertPdfToPptx('exists.pdf');
        expect(result).toBe('Success');
    });
});

describe('runCli', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        setupSpawnMock();
        fs.existsSync.mockReturnValue(true);
        fs.promises.readdir.mockResolvedValue([]);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('runs successfully with valid arguments', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        await runCli(['node', 'convert.js', 'input.pdf', '-o', 'out', '-p', '10', '--no-cleanup']);
        expect(child_process.spawn).toHaveBeenCalled();
    });

    it('runs with default process.argv when no arguments provided', async () => {
        mockParts(['part.001.pdf'], ['part.001.pptx']);
        const originalArgv = process.argv;
        process.argv = ['node', 'convert.js', 'input.pdf'];
        await runCli(); 
        expect(child_process.spawn).toHaveBeenCalled();
        process.argv = originalArgv;
    });

    it('exits with code 1 on conversion error', async () => {
        fs.existsSync.mockReturnValue(false);
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
            throw new Error('process.exit');
        });
        await expect(runCli(['node', 'convert.js', 'missing.pdf'])).rejects.toThrow('process.exit');
        expect(exitSpy).toHaveBeenCalledWith(1);
    });
});
