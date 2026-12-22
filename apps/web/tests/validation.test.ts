import { describe, expect, it } from 'vitest';
import {
  frpHostIssue,
  frpTokenIssue,
  instanceNameIssue,
  integerIssue,
  lanPeersIssue,
  newPasswordIssue,
  portIssue,
  publicHostIssue,
} from '../src/validation';

// Local form validation must match the server rules: a value blocked here is rejected by the server too, and a common form allowed here is accepted by the server too.
describe('local form validation', () => {
  it('instance name: not empty after trimming, at most 128 characters', () => {
    expect(instanceNameIssue('')?.key).toBe('validation.instanceName.required');
    expect(instanceNameIssue('   ')?.key).toBe('validation.instanceName.required');
    expect(instanceNameIssue('a'.repeat(128))).toBeNull();
    expect(instanceNameIssue('a'.repeat(129))?.key).toBe('validation.instanceName.tooLong');
    expect(instanceNameIssue('我的服务器')).toBeNull();
  });

  it('ports and integer ranges', () => {
    for (const bad of ['', '0', '-5', '70000', '1.5', 'abc']) expect(portIssue(bad)).not.toBeNull();
    for (const good of ['1', '25565', '65535', ' 7000 ']) expect(portIssue(good)).toBeNull();
    expect(portIssue('', true)).toBeNull();
    expect(integerIssue('-1', -1)).toBeNull();
    expect(integerIssue('-2', -1)?.key).toBe('validation.number.min');
    expect(integerIssue('33', 3, 32)?.key).toBe('validation.number.range');
  });

  it('new password: any non-empty password up to 128 characters and 72 UTF-8 bytes', () => {
    expect(newPasswordIssue('')).toBeNull();
    expect(newPasswordIssue('1')).toBeNull();
    expect(newPasswordIssue('short')).toBeNull();
    expect(newPasswordIssue('a'.repeat(72))).toBeNull();
    expect(newPasswordIssue('a'.repeat(73))?.key).toBe('server.auth.passwordTooManyBytes');
    expect(newPasswordIssue('a'.repeat(129))?.key).toBe('server.auth.passwordTooLong');
    expect(newPasswordIssue('密'.repeat(24))).toBeNull();
    expect(newPasswordIssue('密'.repeat(25))?.key).toBe('server.auth.passwordTooManyBytes');
  });

  it('frp server address and token', () => {
    expect(frpHostIssue('')).toBeNull();
    expect(frpHostIssue('frp.example.com')).toBeNull();
    expect(frpHostIssue('203.0.113.10')).toBeNull();
    for (const bad of ['frp.example.com:7000', 'https://frp.example.com', 'a b', 'a\\b', '[::1]']) {
      expect(frpHostIssue(bad)?.key).toBe('server.frp.hostInvalid');
    }
    expect(frpTokenIssue('secret')).toBeNull();
    expect(frpTokenIssue('a\u0001b')?.key).toBe('server.frp.tokenInvalid');
    expect(frpTokenIssue('{{x}}')?.key).toBe('server.frp.tokenInvalid');
  });

  it('relay peers', () => {
    expect(lanPeersIssue(['tcp://relay.example.com:11010', 'wss://relay.example.com:443/', 'udp://[2001:db8::1]:11010'])).toBeNull();
    expect(lanPeersIssue(['relay.example.com:11010'])?.params).toEqual({ peer: 'relay.example.com:11010' });
    expect(lanPeersIssue(['tcp://x:99999'])).not.toBeNull();
    expect(lanPeersIssue(['http://relay.example.com:80'])).not.toBeNull();
    expect(lanPeersIssue(['tcp://relay.example.com:11010/'])).not.toBeNull();
  });

  it('public address', () => {
    expect(publicHostIssue('')).toBeNull();
    for (const good of ['203.0.113.10', 'mc.example.com', 'https://mc.example.com/', '2001:db8::1', '[2001:db8::1]']) {
      expect(publicHostIssue(good)).toBeNull();
    }
    expect(publicHostIssue('1.2.3')?.key).toBe('server.publicHost.invalid');
    expect(publicHostIssue('a b')?.key).toBe('server.publicHost.invalid');
    expect(publicHostIssue('mc.example.com:25565')?.key).toBe('server.publicHost.hasPort');
    expect(publicHostIssue('203.0.113.10:25565')?.key).toBe('server.publicHost.hasPort');
    expect(publicHostIssue('[2001:db8::1]:25565')?.key).toBe('server.publicHost.hasPort');
  });
});
