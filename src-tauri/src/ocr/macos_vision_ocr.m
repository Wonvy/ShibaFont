#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <CoreGraphics/CoreGraphics.h>
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static double sf_clamp01(double v) {
    if (!isfinite(v) || v < 0.0) return 0.0;
    if (v > 1.0) return 1.0;
    return v;
}

static char *sf_make_json_cstring(NSDictionary *dict) {
    NSError *jsonErr = nil;
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:dict options:0 error:&jsonErr];
    if (!jsonData || jsonErr != nil) {
        return strdup("{\"ok\":false,\"error\":\"Failed to serialize Vision OCR JSON\"}");
    }
    NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
    if (!jsonStr) {
        return strdup("{\"ok\":false,\"error\":\"Failed to encode Vision OCR UTF-8 string\"}");
    }
    return strdup([jsonStr UTF8String]);
}

char *shibafont_macos_vision_ocr(const uint8_t *bytes, size_t len, const char *langs_csv) {
    @autoreleasepool {
        if (!bytes || len == 0) {
            return sf_make_json_cstring(@{
                @"ok": @NO,
                @"error": @"Empty image buffer"
            });
        }

        if (@available(macOS 10.15, *)) {
            NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:len freeWhenDone:NO];
            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithData:data options:@{}];
            if (!handler) {
                return sf_make_json_cstring(@{
                    @"ok": @NO,
                    @"error": @"Failed to create VNImageRequestHandler"
                });
            }

            VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
            request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
            request.usesLanguageCorrection = YES;

            if (@available(macOS 13.0, *)) {
                request.automaticallyDetectsLanguage = YES;
            }

            NSMutableArray<NSString *> *desiredLangs = [NSMutableArray array];
            if (langs_csv != NULL && strlen(langs_csv) > 0) {
                NSString *csv = [NSString stringWithUTF8String:langs_csv];
                for (NSString *part in [csv componentsSeparatedByString:@","]) {
                    NSString *trimmed = [part stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                    if (trimmed.length > 0) {
                        [desiredLangs addObject:trimmed];
                    }
                }
            }
            if (desiredLangs.count == 0) {
                [desiredLangs addObjectsFromArray:@[@"zh-Hans", @"zh-Hant", @"en-US", @"ja-JP", @"ko-KR"]];
            }

            if (@available(macOS 12.0, *)) {
                NSError *langErr = nil;
                NSArray<NSString *> *supported = [request supportedRecognitionLanguagesAndReturnError:&langErr];
                if (supported && supported.count > 0) {
                    NSMutableArray<NSString *> *filtered = [NSMutableArray array];
                    for (NSString *lang in desiredLangs) {
                        if ([supported containsObject:lang]) {
                            [filtered addObject:lang];
                        }
                    }
                    if (filtered.count > 0) {
                        request.recognitionLanguages = filtered;
                    }
                } else {
                    request.recognitionLanguages = desiredLangs;
                }
            } else {
                request.recognitionLanguages = desiredLangs;
            }

            NSError *performErr = nil;
            BOOL ok = [handler performRequests:@[request] error:&performErr];
            if (!ok || performErr != nil) {
                NSString *errMsg = performErr ? performErr.localizedDescription : @"Vision text recognition failed";
                return sf_make_json_cstring(@{
                    @"ok": @NO,
                    @"error": errMsg
                });
            }

            NSMutableArray<NSDictionary *> *linesOut = [NSMutableArray array];
            NSArray<VNRecognizedTextObservation *> *observations = request.results;
            for (VNRecognizedTextObservation *obs in observations) {
                VNRecognizedText *top = [obs topCandidates:1].firstObject;
                if (!top || top.string.length == 0) {
                    continue;
                }
                NSString *text = top.string;
                CGRect bb = obs.boundingBox;
                double lx = sf_clamp01(bb.origin.x);
                double ly = sf_clamp01(1.0 - bb.origin.y - bb.size.height);
                double lw = sf_clamp01(bb.size.width);
                double lh = sf_clamp01(bb.size.height);

                NSMutableArray<NSDictionary *> *charsOut = [NSMutableArray array];
                NSUInteger idx = 0;
                NSUInteger textLen = text.length;
                while (idx < textLen) {
                    NSRange charRange = [text rangeOfComposedCharacterSequenceAtIndex:idx];
                    idx = NSMaxRange(charRange);
                    NSString *chStr = [text substringWithRange:charRange];
                    NSString *trimmedCh = [chStr stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                    if (trimmedCh.length == 0) {
                        continue;
                    }
                    NSError *boxErr = nil;
                    VNRectangleObservation *rectObs = [top boundingBoxForRange:charRange error:&boxErr];
                    if (rectObs && boxErr == nil) {
                        CGRect cb = rectObs.boundingBox;
                        double cx = sf_clamp01(cb.origin.x);
                        double cy = sf_clamp01(1.0 - cb.origin.y - cb.size.height);
                        double cw = sf_clamp01(cb.size.width);
                        double ch = sf_clamp01(cb.size.height);
                        [charsOut addObject:@{
                            @"ch": chStr,
                            @"x": @(cx),
                            @"y": @(cy),
                            @"w": @(cw),
                            @"h": @(ch),
                            @"confidence": @(sf_clamp01(top.confidence))
                        }];
                    }
                }

                [linesOut addObject:@{
                    @"text": text,
                    @"x": @(lx),
                    @"y": @(ly),
                    @"w": @(lw),
                    @"h": @(lh),
                    @"confidence": @(sf_clamp01(top.confidence)),
                    @"chars": charsOut
                }];
            }

            return sf_make_json_cstring(@{
                @"ok": @YES,
                @"lines": linesOut
            });
        } else {
            return sf_make_json_cstring(@{
                @"ok": @NO,
                @"error": @"Apple Vision text recognition requires macOS 10.15 or later"
            });
        }
    }
}

void shibafont_macos_vision_free(char *ptr) {
    if (ptr != NULL) {
        free(ptr);
    }
}
