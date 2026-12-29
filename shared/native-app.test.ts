import { describe, expect, it } from 'vitest'
import { APP_FEEDBACK, APP_FLOOR, APP_LATEST, feedbackLink, olderThan } from './native-app.ts'

describe('which of two versions came first', () => {
  it('goes part by part, as numbers', () => {
    expect(olderThan('1.2.0', '1.10.0')).toBe(true)
    expect(olderThan('1.10.0', '1.2.0')).toBe(false)
    expect(olderThan('1.0', '1.0.1')).toBe(true)
    expect(olderThan('2.0.0', '2.0.0')).toBe(false)
  })
  it('never calls old what it can’t read: a build with no number, or none at all', () => {
    expect(olderThan('dev', '1.0.0')).toBe(false)
    expect(olderThan(undefined, '1.0.0')).toBe(false)
    expect(olderThan('1.0.0', 'soon')).toBe(false)
    expect(olderThan('-foo', '1.0.0')).toBe(false)
    expect(olderThan('+1', '1.0.0')).toBe(false)
    expect(olderThan('1..0', '2.0.0')).toBe(false)
    expect(olderThan('1. 2.0', '2.0.0')).toBe(false)
    expect(olderThan('', '1.0.0')).toBe(false)
  })
  it('reads past what follows a dash or plus', () => {
    expect(olderThan('1.0.0-beta.2', '1.0.1')).toBe(true)
    expect(olderThan('0.19.0+1', '0.20.0')).toBe(true)
    expect(olderThan('0.20.0+5', '0.19.0')).toBe(false)
    expect(olderThan('0.19.0+1', '0.19.0+2')).toBe(false)
  })
  it('never asks for an app newer than the newest there is', () => {
    for (const latest of Object.values(APP_LATEST)) expect(olderThan(latest, APP_FLOOR)).toBe(false)
  })
})

describe('a letter to the people who make Murmur', () => {
  it('begins with which Murmur and which app it is about, under where the person writes', () => {
    const link = new URL(feedbackLink({ murmur: '0.23.0', app: '0.3.0', platform: 'ios' }))
    expect(link.protocol).toBe('mailto:')
    expect(link.pathname).toBe(APP_FEEDBACK)
    expect(link.searchParams.get('subject')).toBe('Murmur feedback')
    expect(link.searchParams.get('body')).toBe('\n\n\nMurmur 0.23.0, iPhone app 0.3.0')
  })
  it('names the Android app, and leaves out a version it does not know', () => {
    expect(new URL(feedbackLink({ murmur: 'dev', app: undefined, platform: 'android' })).searchParams.get('body')).toBe('\n\n\nMurmur dev, Android app')
  })
  it('on a computer names the desktop app, or only Murmur in a browser', () => {
    const body = (app: string | undefined) => new URL(feedbackLink({ murmur: '0.23.0', app, platform: undefined })).searchParams.get('body')
    expect(body('0.5.0')).toBe('\n\n\nMurmur 0.23.0, desktop app 0.5.0')
    expect(body(undefined)).toBe('\n\n\nMurmur 0.23.0')
  })
})
