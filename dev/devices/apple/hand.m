// A hand for a simulated iPhone, iPad or Apple Watch: it touches the screen, presses keys and buttons, turns
// the device and moves a folding one's hinge. Xcode can do all of that by hand, in Device Hub, but gives
// scripts no way to (simctl has none). This runs inside the simulator, where it hands the system the
// same input events Device Hub does:
//
//   xcrun --sdk iphonesimulator clang -fobjc-arc -framework CoreGraphics -framework Foundation -framework IOKit hand.m -o hand
//   xcrun simctl spawn <udid> hand
//
// It takes a line at a time, and answers each with "ok", or with what's wrong:
//
//   touch <screen> <x> <y> <seconds>          a tap, or a longer press
//   drag <screen> <x> <y> <x> <y> <seconds>   a finger drawn from one place to another
//   keys <text>                               typed on a keyboard, one key at a time
//   press <button>                            lock, on its side, or home
//   hinge <degrees> <seconds>                 0 is closed, 180 is flat
//   turn <way>                                portrait, portraitUpsideDown, landscapeLeft or landscapeRight, for a folding one
//   post <name>                               a notification between processes, as notifyutil -p sends one
//
// A screen goes by its id (uniqueId in "devicectl device info displays"). Places are fractions of the screen as
// it's built, from its top left: 0.5 0.5 is the middle.
//
// None of this is a public interface, so a new Xcode may need a change here. How Device Hub talks to the
// hinge was worked out by Artem Novichkov (github.com/artemnovichkov/hinge), and that each screen needs a
// touchscreen of its own by Karolina Samorek (github.com/skarol/duoctl). Both are MIT licensed.

#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <dlfcn.h>
#import <mach/mach_time.h>
#import <notify.h>
#import <objc/message.h>

typedef struct __IOHIDEvent *Event;
typedef struct __IOHIDEventSystemClient *Client;

extern Client IOHIDEventSystemClientCreateWithType(CFAllocatorRef, int type, CFDictionaryRef);
extern void IOHIDEventSystemClientDispatchEvent(Client, Event);
extern CFArrayRef IOHIDEventSystemClientCopyServices(Client);
extern CFTypeRef IOHIDServiceClientCopyProperty(CFTypeRef service, CFStringRef key);
extern CFDataRef IOCFSerialize(CFTypeRef, CFOptionFlags);
extern Event IOHIDEventCreateVendorDefinedEvent(CFAllocatorRef, uint64_t time, uint32_t page, uint32_t usage,
    uint32_t version, const uint8_t *data, CFIndex length, uint32_t options);
extern Event IOHIDEventCreateDigitizerEvent(CFAllocatorRef, uint64_t time, uint32_t kind, uint32_t index, uint32_t identity,
    uint32_t changed, uint32_t buttons, double x, double y, double z, double pressure, double barrel, Boolean range,
    Boolean touch, uint32_t options);
extern Event IOHIDEventCreateDigitizerFingerEvent(CFAllocatorRef, uint64_t time, uint32_t index, uint32_t identity,
    uint32_t changed, double x, double y, double z, double pressure, double twist, Boolean range, Boolean touch, uint32_t options);
extern Event IOHIDEventCreateKeyboardEvent(CFAllocatorRef, uint64_t time, uint32_t page, uint32_t usage, Boolean down, uint32_t options);
extern void IOHIDEventAppendEvent(Event parent, Event child, uint32_t options);
extern void IOHIDEventSetIntegerValue(Event, uint32_t field, CFIndex value);

enum {
  WATCHES = 1, SENDS = 4,                     // what a client of the event system is for
  RANGE = 1 << 0, TOUCH = 1 << 1, MOVED = 1 << 2, IDENTITY = 1 << 5,
  HAND = 3, ON_A_DISPLAY = (11 << 16) | 25,
  READY = 10,                                 // the event system has taken the touchscreen on
};
static const double RATE = 60;                // steps a second, of anything that moves
static NSString *const OK = @"ok";

static void rest(double seconds) { usleep((useconds_t)(seconds * 1e6)); }

// ── The hinge, and which way up the device is held ──────────────────────────

static void tell(Client client, NSString *control, NSString *type, id value) {
  // Xcode 27.1 and 27.2 name the sender differently. The value is absolute, so both can be sent.
  for (NSString *provider in @[ @"com.apple.Virtualization.VirtualMachines", @"com.apple.Virtualization" ]) {
    NSDictionary *what = @{ @"provider": provider, @"source": control, @"type": type, @"value": value };
    NSData *data = CFBridgingRelease(IOCFSerialize((__bridge CFTypeRef)what, 1));
    Event event = IOHIDEventCreateVendorDefinedEvent(NULL, mach_absolute_time(), 0xFF61, 0x5B, 0, data.bytes, (CFIndex)data.length, 0);
    IOHIDEventSystemClientDispatchEvent(client, event);
    CFRelease(event);
  }
}

static NSString *hinge(Client client, double to, double seconds) {
  static double from = 0;
  int steps = MAX(1, (int)(seconds * RATE));
  for (int step = 1; step <= steps; step++) {
    double t = (double)step / steps;
    tell(client, @"hinge-slider-control", @"range", @(from + (to - from) * t * t * (3 - 2 * t)));
    rest(1 / RATE);
  }
  from = to;
  return OK;
}

static NSString *turn(Client client, NSString *way) {
  NSDictionary *names = @{ @"portrait" : @"portrait", @"portraitUpsideDown" : @"pud", @"landscapeLeft" : @"landscape-left", @"landscapeRight" : @"landscape-right" };
  if (!names[way]) return @"turn it which way?";
  tell(client, @"orientation-picker-control", @"enum", names[way]);
  return OK;
}

// ── Touch ───────────────────────────────────────────────────────────────────

/// What each of the device's touchscreens says of itself. A folding phone has two.
static NSArray<NSDictionary *> *touchscreens(void) {
  Client client = IOHIDEventSystemClientCreateWithType(NULL, WATCHES, NULL);
  NSMutableArray *found = [NSMutableArray array];
  for (id service in (NSArray *)CFBridgingRelease(client ? IOHIDEventSystemClientCopyServices(client) : NULL)) {
    NSMutableDictionary *about = [NSMutableDictionary dictionary];
    for (NSString *key in @[ @"PrimaryUsagePage", @"PrimaryUsage", @"DeviceUsagePairs", @"Product", @"Transport", @"Built-In", @"DeviceTypeHint", @"displayUUID" ])
      about[key] = CFBridgingRelease(IOHIDServiceClientCopyProperty((__bridge CFTypeRef)service, (__bridge CFStringRef)key));
    if ([about[@"PrimaryUsagePage"] intValue] == 0x0D && about[@"displayUUID"]) [found addObject:about];
  }
  return found;
}

/// A touchscreen of our own in front of one of the device's screens.
@interface Glass : NSObject
@property (copy) NSDictionary *about;
@property (strong) dispatch_semaphore_t ready;
@property (strong) id service;
@end

@implementation Glass
- (id)propertyForKey:(NSString *)key forService:(id)service { return self.about[key]; }
- (BOOL)setProperty:(id)value forKey:(NSString *)key forService:(id)service { return YES; }
- (id)copyEventMatching:(NSDictionary *)matching forService:(id)service { return nil; }
- (BOOL)setOutputEvent:(id)event forService:(id)service { return YES; }
- (void)notification:(NSInteger)type withProperty:(NSDictionary *)property forService:(id)service {
  if (type == READY) dispatch_semaphore_signal(self.ready);
}

+ (Glass *)over:(NSString *)screen {
  static NSMutableDictionary<NSString *, Glass *> *kept;  // for good: letting go of one aborts
  if (!kept) kept = [NSMutableDictionary dictionary];
  if (kept[screen]) return kept[screen];
  for (NSDictionary *about in touchscreens()) {
    if ([screen caseInsensitiveCompare:about[@"displayUUID"]] != NSOrderedSame) continue;
    dlopen("/System/Library/PrivateFrameworks/HID.framework/HID", RTLD_NOW);
    Glass *glass = [Glass new];
    glass.about = about;
    glass.ready = dispatch_semaphore_create(0);
    glass.service = [NSClassFromString(@"HIDVirtualEventService") new];
    if (!glass.service) return nil;
    kept[screen] = glass;
    ((void (*)(id, SEL, id))objc_msgSend)(glass.service, NSSelectorFromString(@"setDelegate:"), glass);
    ((void (*)(id, SEL, id))objc_msgSend)(glass.service, NSSelectorFromString(@"setDispatchQueue:"), dispatch_queue_create("hand", NULL));
    ((void (*)(id, SEL))objc_msgSend)(glass.service, NSSelectorFromString(@"activate"));
    dispatch_semaphore_wait(glass.ready, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC));
    return glass;
  }
  return nil;
}

- (void)finger:(CGPoint)at down:(BOOL)down changed:(uint32_t)changed {
  uint64_t now = mach_absolute_time();
  Event hand = IOHIDEventCreateDigitizerEvent(NULL, now, HAND, 0, 0, changed, 0, at.x, at.y, 0, 0, 0, down, down, 0);
  Event finger = IOHIDEventCreateDigitizerFingerEvent(NULL, now, 1, 2, changed, at.x, at.y, 0, down, 0, down, down, 0);
  IOHIDEventSetIntegerValue(hand, ON_A_DISPLAY, 1);
  IOHIDEventSetIntegerValue(finger, ON_A_DISPLAY, 1);
  IOHIDEventAppendEvent(hand, finger, 0);
  ((BOOL (*)(id, SEL, id))objc_msgSend)(self.service, NSSelectorFromString(@"dispatchEvent:"), (__bridge id)hand);
  CFRelease(finger);
  CFRelease(hand);
}
@end

static NSString *drag(NSString *screen, CGPoint from, CGPoint to, double seconds) {
  Glass *glass = [Glass over:screen];
  if (!glass) return @"that screen has no touchscreen";
  [glass finger:from down:YES changed:RANGE | TOUCH | IDENTITY];
  if (CGPointEqualToPoint(from, to)) {
    rest(seconds);
  } else {
    int steps = MAX(2, (int)(seconds * RATE));
    for (int step = 1; step <= steps; step++) {
      double t = (double)step / steps;
      rest(1 / RATE);
      [glass finger:CGPointMake(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t) down:YES changed:MOVED];
    }
  }
  [glass finger:to down:NO changed:RANGE | TOUCH | IDENTITY];
  return OK;
}

// ── Keys ────────────────────────────────────────────────────────────────────

/// Where each character is on a US keyboard: its key, and whether shift is held.
static BOOL keyFor(unichar c, uint32_t *key, BOOL *shift) {
  *shift = NO;
  if (c >= 'a' && c <= 'z') return *key = 0x04 + c - 'a', YES;
  if (c >= 'A' && c <= 'Z') return *key = 0x04 + c - 'A', *shift = YES;
  if (c >= '1' && c <= '9') return *key = 0x1E + c - '1', YES;
  const char *plain = "\n\e\b\t -=[]\\ ;'`,./", *shifted = "    \x01_+{}| :\"~<>?";
  const uint32_t first = 0x28;
  if (c == '0') return *key = 0x27, YES;
  const char *numbers = "!@#$%^&*(";
  for (int i = 0; numbers[i]; i++) if (numbers[i] == c) return *key = 0x1E + i, *shift = YES;
  if (c == ')') return *key = 0x27, *shift = YES;
  for (int i = 0; plain[i]; i++) {
    if (plain[i] == c && !(c == ' ' && i != 4)) return *key = first + i, YES;
    if (shifted[i] == c && c != ' ') return *key = first + i, *shift = YES;
  }
  return NO;
}

static NSString *keys(Client client, NSString *text) {
  void (^press)(uint32_t, BOOL) = ^(uint32_t key, BOOL down) {
    Event event = IOHIDEventCreateKeyboardEvent(NULL, mach_absolute_time(), 0x07, key, down, 0);
    IOHIDEventSystemClientDispatchEvent(client, event);
    CFRelease(event);
    rest(0.015);
  };
  for (NSUInteger i = 0; i < text.length; i++) {
    uint32_t key;
    BOOL shift;
    if (!keyFor([text characterAtIndex:i], &key, &shift)) return @"there's no key for one of those characters";
    if (shift) press(0xE1, YES);
    press(key, YES);
    press(key, NO);
    if (shift) press(0xE1, NO);
  }
  return OK;
}

// ── Buttons ─────────────────────────────────────────────────────────────────

/// An iPhone without a Home button still knows what one does.
static NSString *press(Client client, NSString *button) {
  NSDictionary<NSString *, NSNumber *> *buttons = @{ @"lock" : @0x30, @"home" : @0x40 };
  if (!buttons[button]) return @"press which button?";
  for (int down = 1; down >= 0; down--) {
    Event event = IOHIDEventCreateKeyboardEvent(NULL, mach_absolute_time(), 0x0C, buttons[button].unsignedIntValue, down, 0);
    IOHIDEventSystemClientDispatchEvent(client, event);
    CFRelease(event);
    rest(0.1);
  }
  return OK;
}

// ── What it's told ──────────────────────────────────────────────────────────

static NSString *act(Client client, NSString *line) {
  NSArray<NSString *> *said = [line componentsSeparatedByString:@" "];
  NSString *what = said[0];
  double (^number)(NSUInteger) = ^(NSUInteger i) { return said[i].doubleValue; };
  CGPoint (^place)(NSUInteger) = ^(NSUInteger i) { return CGPointMake(fmin(fmax(number(i), 0), 1), fmin(fmax(number(i + 1), 0), 1)); };

  if ([what isEqual:@"touch"] && said.count == 5) return drag(said[1], place(2), place(2), number(4));
  if ([what isEqual:@"drag"] && said.count == 7) return drag(said[1], place(2), place(4), number(6));
  if ([what isEqual:@"keys"] && said.count > 1) return keys(client, [line substringFromIndex:5]);
  if ([what isEqual:@"press"] && said.count == 2) return press(client, said[1]);
  if ([what isEqual:@"hinge"] && said.count == 3) return hinge(client, fmin(fmax(number(1), 0), 180), number(2));
  if ([what isEqual:@"turn"] && said.count == 2) return turn(client, said[1]);
  if ([what isEqual:@"post"] && said.count == 2) return notify_post(said[1].UTF8String) == NOTIFY_STATUS_OK ? OK : @"it wasn't posted";
  return @"touch, drag, keys, press, hinge, turn or post (see hand.m)";
}

int main(void) {
  Client client = IOHIDEventSystemClientCreateWithType(NULL, SENDS, NULL);
  char *line = NULL;
  size_t room = 0;
  ssize_t length;
  while ((length = getline(&line, &room, stdin)) > 0) @autoreleasepool {
    if (line[length - 1] == '\n') line[length - 1] = 0;
    puts((client ? act(client, @(line)) : @"the event system didn't answer").UTF8String);
    fflush(stdout);
  }
  return 0;
}
