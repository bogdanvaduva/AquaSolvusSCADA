'use strict';

/**
 * Mails through the real nodemailer to a local SMTP server: receivers, sender and attachment.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const sinon = require('sinon');
const notificator = require('../../runtime/notificator');

describe('Notificator - mail delivery', () => {
    let server;
    let received;
    let warnings;

    beforeEach(async () => {
        received = { from: null, to: [], data: '' };
        warnings = [];
        sinon.stub(console, 'log');
        server = net.createServer((socket) => {
            let buffer = '';
            let data = false;
            socket.on('error', () => {});
            socket.write('220 test\r\n');
            socket.on('data', (chunk) => {
                buffer += chunk;
                let end;
                while ((end = buffer.indexOf('\r\n')) >= 0) {
                    const line = buffer.slice(0, end);
                    buffer = buffer.slice(end + 2);
                    if (data) {
                        data = line !== '.';
                        data ? received.data += line + '\n' : socket.write('250 ok\r\n');
                    } else if (/^DATA/i.test(line)) {
                        data = true;
                        socket.write('354 go\r\n');
                    } else if (/^QUIT/i.test(line)) {
                        socket.end('221 bye\r\n');
                    } else {
                        const address = (line.match(/<(.*)>/) || [])[1];
                        if (/^MAIL/i.test(line)) received.from = address;
                        if (/^RCPT/i.test(line)) received.to.push(address);
                        socket.write(/^EHLO/i.test(line) ? '250-test\r\n250 AUTH PLAIN\r\n' : /^AUTH/i.test(line) ? '235 ok\r\n' : '250 ok\r\n');
                    }
                }
            });
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    });

    afterEach(async () => {
        sinon.restore();
        await new Promise(resolve => server.close(resolve));
    });

    function send(to, smtp = {}, attachments = null) {
        const manager = notificator.create({
            events: { on() {} },
            settings: { smtp: Object.assign({ host: '127.0.0.1', port: String(server.address().port), mailsender: 'scada@plant.ro' }, smtp) },
            logger: { info() {}, warn(message) { warnings.push(message); }, error() {} }
        });
        return manager.sendMailMessage(null, to, 'Alarm', 'Tank 1 high', null, attachments);
    }

    it('sends to every receiver of a list separated by ; or ,', async () => {
        for (const list of ['a@x.ro;b@x.ro', ' a@x.ro ; b@x.ro; ', 'a@x.ro, b@x.ro', 'Ion Pop <a@x.ro>; Ana <b@x.ro>']) {
            received.to = [];
            await send(list);
            assert.deepEqual(received.to, ['a@x.ro', 'b@x.ro'], list);
        }
        assert.equal(received.from, 'scada@plant.ro');
        assert.deepEqual(warnings, []);
    });

    it('sends to the valid receivers and logs the others', async () => {
        await send('a@x.ro;wrong');
        assert.deepEqual(received.to, ['a@x.ro']);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /wrong/);
    });

    it('fails when no receiver is valid', async () => {
        await assert.rejects(send('wrong'));
        assert.deepEqual(received.to, []);
    });

    it('a Mail sender that is only a name is sent with the address of the username', async () => {
        await send('a@x.ro', { mailsender: 'Station 1', username: 'user@plant.ro', password: 'p' });
        assert.equal(received.from, 'user@plant.ro');
        assert.match(received.data, /^From: Station 1 <user@plant\.ro>$/m);
    });

    it('attaches a file as a report does', async () => {
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mail-')), 'report.pdf');
        fs.writeFileSync(file, '%PDF-1.4 test');
        await send('a@x.ro', {}, { path: file });
        fs.rmSync(path.dirname(file), { recursive: true });
        assert.match(received.data, /filename=report\.pdf/);
        assert.ok(received.data.includes(Buffer.from('%PDF-1.4 test').toString('base64')));
    });
});
