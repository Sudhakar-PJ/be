# Operate

The default mode for every screen in this app. On an Operate surface the user came to get a
job done, so the page is first a working product of its category and the visual world serves
it.

## Directions

Someone who uses tools like this one should know where everything is before they notice the
world. The world lends four things and only these: type, palette, density, and one signature
move. It never supplies the layout, the navigation model, or the controls.

Colour is restrained and does real jobs: state colours, selection, focus, the primary action,
data series, and the signature move. Neutrals carry the surfaces; a second neutral layer
(slightly cooler or warmer) separates sidebars, toolbars and panels from content. Restraint
still means colour working with precision, not an untuned grey screen with an afterthought
accent.

Read every candidate direction through that limit. A world taken from a tool or instrument the
audience operates (a terminal, a scope, a control panel, a cockpit) or from a fictional
interface comes back as a costume of that tool on a working screen: take from it only what
transfers as type, palette, density and a signature move. Navigation and controls stay the
standard ones: shadcn components on Radix.

Write each direction's first viewport as the product's shell first: the navigation, the work
areas and what each is for, the data the user reads first and its states, and then where the
signature move lives. Expression may never obscure the task, state, or familiar affordance.
Name the signature move concretely, so the build can find it: a schedule set in a timetable's
column rhythm, task status drawn as a progress rail. A direction whose world shows up only as a
colour scheme has not found its move yet.

## The finish bar

The best product in the category: an aligned grid, consistent spacing, a real type scale and
clear hierarchy. Every control is one the user already knows how to use: buttons, tabs, inputs,
selects, filters, tables with sortable headers, navigation that reads as navigation. The
signature move adds to a screen that is already that clean; it never stands in for it.

Build with the screen's real content: realistic data with plausible values and units, real
labels, and the states worth seeing (an error, a blocked task, an empty filter result). State
colours sit on top of the palette only where they carry meaning.

Self-check every render: with the name covered, does it read as a product of its category,
could the user do the task from it, and is it at least as clean as the category standard and
more distinctive than it?
