// Undo and redo for anything that changes layers.
//
// USD tells a layer's state delegate about every single change right before it
// happens: a field set, a spec created, deleted or moved. While a Transaction is
// open, the delegates here note how to take each of these back. So an edit may
// use any part of USD's API, in any number of layers, and never has to describe
// how it is undone.
#pragma once

#include "core.h"

#include "pxr/usd/sdf/layer.h"

/// Records what happens to all layers while it exists, as one step to undo.
/// Everything is rolled back unless commit() is called.
class Transaction {
public:
    /// Steps with the same `gesture` become one, such as those of a drag. Zero
    /// stands for a step of its own.
    explicit Transaction(const std::string& label, int gesture = 0);
    ~Transaction();
    Transaction(const Transaction&) = delete;
    Transaction& operator=(const Transaction&) = delete;
    void commit();
    /// The ids of the layers that have changed so far.
    std::vector<std::string> layers() const;
private:
    int _gesture;
    bool _done = false;
};

/// Makes one step out of all transactions until endGroup(), with this label.
void beginGroup(const std::string& label);
/// @param keep false takes back what the group has done.
void endGroup(bool keep);

/// These return false if there is nothing to undo or redo.
bool undoStep();
bool redoStep();
/// Undoes or redoes until the step with this id is the last one done. Zero
/// stands for the state before all steps.
bool jumpToStep(int id);
void clearHistory();
/// Remembers that the layer is in its file the way it is now.
void noteSaved(const std::string& layerId);
/// Writes all steps, what can be undone, and which layers are not in their files.
void writeHistory(Json& j);
