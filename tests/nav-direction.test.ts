import { test } from "node:test";
import assert from "node:assert/strict";
import { navDirection } from "../lib/nav-direction.ts";

test("tabs slide by their order in the bar", () => {
  assert.equal(navDirection("/", "/plan"), "tab-next");
  assert.equal(navDirection("/profile", "/activities"), "tab-prev");
  assert.equal(navDirection("/", "/?prompt=ciao"), "fade");
});

test("deeper pages push, shallower ones pop", () => {
  assert.equal(navDirection("/activities", "/activities/abc"), "forward");
  assert.equal(navDirection("/activities/abc", "/activities/abc/edit"), "forward");
  assert.equal(navDirection("/activities/abc", "/activities"), "back");
  assert.equal(navDirection("/", "/plan/123"), "forward");
  assert.equal(navDirection("/plan/123", "/"), "back");
  assert.equal(navDirection("/profile", "/settings"), "forward");
  assert.equal(navDirection("/settings?tab=coach", "/profile"), "back");
});

test("same level and pages outside the tabs fade", () => {
  assert.equal(navDirection("/activities/a", "/activities/b"), "fade");
  assert.equal(navDirection("/login", "/"), "fade");
  assert.equal(navDirection("/", "/onboarding"), "fade");
});
